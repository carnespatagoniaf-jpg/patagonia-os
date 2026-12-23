-- Cobros de cuenta corriente en carnicerías. No crea ventas de Mostrador.
alter table public.customer_payments add column if not exists request_id uuid;
alter table public.customer_payments add column if not exists pos_shift_id uuid references public.pos_shifts(id);
create unique index if not exists customer_payments_request_id_unique
  on public.customer_payments (company_id, request_id) where request_id is not null;

create or replace function public.cashier_customer_access()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case when p.role <> 'cashier' or
      coalesce(c.features, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
        'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado'] then true
    else c.active and public.company_plan_allows('estandar')
      and 'clientes_cajero' = any(coalesce(c.features, '{}'))
      and not ('no:customers.manage' = any(coalesce(c.features, '{}')))
      and not ('no:customers.collect' = any(coalesce(c.features, '{}')))
      and not ('customers.manage' = any(coalesce(p.denied_permissions, '{}')))
      and not ('customers.collect' = any(coalesce(p.denied_permissions, '{}')))
    end from public.profiles p join public.companies c on c.id = p.company_id
    where p.id = auth.uid() and p.active), false);
$$;
revoke all on function public.cashier_customer_access() from public, anon, authenticated;

-- Las cuentas son compartidas entre locales, pero la función opcional debe proteger también la lectura directa.
create policy customers_cashier_feature on public.customers as restrictive for select to authenticated
  using (public.cashier_customer_access());
create policy customer_charges_cashier_feature on public.customer_charges as restrictive for select to authenticated
  using (public.cashier_customer_access());
create policy customer_payments_cashier_feature on public.customer_payments as restrictive for select to authenticated
  using (public.cashier_customer_access());
create policy customer_charge_items_cashier_feature on public.customer_charge_items as restrictive for select to authenticated
  using (public.cashier_customer_access());

-- customer_balance es una vista de postgres y debe filtrar explícitamente: RLS no alcanza.
do $mig$ declare v_sql text;
begin
  v_sql := regexp_replace(pg_get_viewdef('public.customer_balance'::regclass, true), ';[[:space:]]*$', '');
  execute 'create or replace view public.customer_balance as select * from (' || v_sql ||
    ') b where public.cashier_customer_access()';
end $mig$;

-- Un cajero de carnicería no puede modificar fichas o historia desde RPC antiguas.
create or replace function public.cashier_customer_write_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare p public.profiles%rowtype; v_branch uuid; v_customer uuid;
begin
  select * into p from public.profiles where id = auth.uid() and active;
  if p.role is distinct from 'cashier' or not exists (
    select 1 from public.companies c where c.id = p.company_id and c.active
      and not (coalesce(c.features, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
        'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado'])) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if not public.cashier_customer_access() then raise exception 'Clientes no está habilitado para tu usuario'; end if;
  -- El remito de carnicería agrega la dirección inmediatamente después de crear el cargo.
  if tg_op = 'UPDATE' and tg_table_name = 'customer_charges' then
    if current_setting('app.cashier_charge_address', true) = 'yes'
       and (to_jsonb(new) - 'delivery_address') = (to_jsonb(old) - 'delivery_address') then
      return new;
    end if;
  end if;
  if tg_op <> 'INSERT' then raise exception 'Solo el dueño o administrador puede modificar clientes y movimientos anteriores'; end if;
  if tg_table_name = 'customers' then raise exception 'Solo el dueño o administrador puede crear clientes'; end if;
  if tg_table_name = 'customer_charges'
     and current_setting('app.cashier_charge_items', true) is distinct from 'yes' then
    raise exception 'El cajero debe cargar una venta con productos';
  end if;
  v_customer := new.customer_id;
  select branch_id into v_branch from public.customers
    where id = v_customer and company_id = p.company_id and active;
  if v_branch is null then raise exception 'Cliente inválido'; end if;
  if tg_table_name = 'customer_payments' then
    if new.request_id is null then raise exception 'Usá el cobro de cuenta corriente para registrar este pago'; end if;
    if new.branch_id <> v_branch then raise exception 'El pago debe registrarse en la sucursal del cliente'; end if;
  end if;
  if new.company_id <> p.company_id or not public.my_branch_allowed(v_branch) then
    raise exception 'Sucursal no autorizada';
  end if;
  return new;
end;
$$;
revoke all on function public.cashier_customer_write_guard() from public, anon, authenticated;
create trigger customers_cashier_write before insert or update or delete on public.customers
  for each row execute function public.cashier_customer_write_guard();
create trigger customer_charges_cashier_write before insert or update or delete on public.customer_charges
  for each row execute function public.cashier_customer_write_guard();
create trigger customer_payments_cashier_write before insert or update or delete on public.customer_payments
  for each row execute function public.cashier_customer_write_guard();

-- Solo la venta detallada de carnicería habilita la inserción del cargo del cajero.
create or replace function public.create_butcher_charge_with_items(p_customer_id uuid, p_branch_id uuid, p_charge_date date,
  p_items jsonb, p_reason text default null, p_adjustment numeric default 0, p_delivery_address text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb; c uuid; a text;
  v_flag text := current_setting('app.cashier_charge_items', true);
  v_address_flag text := current_setting('app.cashier_charge_address', true);
begin
  c := public.butcher_remito_caller(p_branch_id);
  select address into a from public.customers where id = p_customer_id and company_id = c for share;
  if not found then raise exception 'Cliente inválido'; end if;
  a := nullif(btrim(coalesce(p_delivery_address, a)), '');
  if length(a) > 1000 then raise exception 'La dirección admite hasta 1000 caracteres'; end if;
  if (select role from public.profiles where id = auth.uid()) = 'cashier' then
    perform set_config('app.cashier_charge_items', 'yes', true);
  end if;
  r := public.create_customer_charge_with_items(p_customer_id, p_branch_id, p_charge_date, p_items, p_reason, p_adjustment);
  perform set_config('app.cashier_charge_items', coalesce(v_flag, ''), true);
  if (select role from public.profiles where id = auth.uid()) = 'cashier' then
    perform set_config('app.cashier_charge_address', 'yes', true);
  end if;
  update public.customer_charges set delivery_address = a where id = (r->>'id')::uuid and company_id = c;
  perform set_config('app.cashier_charge_address', coalesce(v_address_flag, ''), true);
  return r || jsonb_build_object('delivery_address', a);
end;
$$;
revoke all on function public.create_butcher_charge_with_items(uuid,uuid,date,jsonb,text,numeric,text) from public, anon;
grant execute on function public.create_butcher_charge_with_items(uuid,uuid,date,jsonb,text,numeric,text) to authenticated;

-- Solo el cajero usa esta RPC; los flujos existentes del dueño y de otros sistemas siguen con su firma original.
create or replace function public.register_butcher_cashier_payment(
  p_request_id uuid, p_customer_id uuid, p_branch_id uuid, p_payment_date date,
  p_amount numeric, p_account_id uuid, p_pos_shift_id uuid default null, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_customer public.customers%rowtype;
  v_account public.treasury_accounts%rowtype;
  v_shift public.pos_shifts%rowtype;
  v_previous public.customer_payments%rowtype;
  v_payment_id uuid := gen_random_uuid();
  v_movement_id uuid;
  v_balance numeric(14,2);
begin
  select * into v_profile from public.profiles where id = auth.uid() and active;
  if v_profile.role is distinct from 'cashier' or not public.cashier_customer_access() then
    raise exception 'No tenés permiso para registrar este cobro';
  end if;
  if p_request_id is null then raise exception 'Falta el identificador del cobro'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_previous from public.customer_payments
    where company_id = v_profile.company_id and request_id = p_request_id;
  if found then
    if v_previous.customer_id is distinct from p_customer_id or v_previous.branch_id is distinct from p_branch_id
       or v_previous.payment_date is distinct from p_payment_date or v_previous.amount is distinct from p_amount
       or v_previous.account_id is distinct from p_account_id
       or v_previous.created_by is distinct from auth.uid()
       or v_previous.notes is distinct from p_notes
       or v_previous.pos_shift_id is distinct from p_pos_shift_id then
      raise exception 'Este identificador ya corresponde a otro cobro';
    end if;
    select balance into v_balance from public.customer_balance where customer_id = p_customer_id;
    return jsonb_build_object('id', v_previous.id, 'balance', v_balance, 'repeated', true);
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Ingresá un importe válido con hasta dos decimales';
  end if;
  if p_payment_date is distinct from public.today_ar() then
    raise exception 'El cobro del cajero debe registrarse con la fecha de hoy';
  end if;
  select * into v_customer from public.customers where id = p_customer_id
    and company_id = v_profile.company_id and active for update;
  if not found then raise exception 'Cliente inválido'; end if;
  if p_branch_id is distinct from v_customer.branch_id or not public.my_branch_allowed(p_branch_id) then
    raise exception 'Solo podés cobrar clientes de tu sucursal';
  end if;
  select * into v_account from public.treasury_accounts where id = p_account_id
    and company_id = v_profile.company_id and active and cheque_role is null and not coalesce(is_safe, false)
    and (branch_id is null or branch_id = p_branch_id);
  if not found or v_account.payment_method is null then raise exception 'Elegí una cuenta de cobro válida'; end if;
  if v_account.payment_method = 'cash' then
    select * into v_shift from public.pos_shifts where id = p_pos_shift_id
      and company_id = v_profile.company_id and branch_id = p_branch_id and status = 'open' for share;
    if not found then raise exception 'Abrí la caja de esta sucursal antes de cobrar en efectivo'; end if;
  elsif p_pos_shift_id is not null then
    raise exception 'Solo los cobros en efectivo se vinculan a la caja';
  end if;
  select balance into v_balance from public.customer_balance where customer_id = p_customer_id;
  if p_amount > coalesce(v_balance, 0) then raise exception 'El pago supera el saldo pendiente'; end if;
  insert into public.treasury_movements (company_id, branch_id, account_id, direction, amount,
    movement_type, reference_type, reference_id, occurred_on, notes, created_by, pos_shift_id)
  values (v_profile.company_id, p_branch_id, p_account_id, 'in', p_amount,
    'cobro_cliente', 'customer', p_customer_id, p_payment_date,
    coalesce(nullif(btrim(p_notes), ''), 'Cobro a cliente'), auth.uid(),
    case when v_account.payment_method = 'cash' then p_pos_shift_id else null end)
  returning id into v_movement_id;
  insert into public.customer_payments (id, company_id, branch_id, customer_id, payment_date,
    amount, account_id, treasury_movement_id, notes, created_by, request_id, pos_shift_id)
  values (v_payment_id, v_profile.company_id, p_branch_id, p_customer_id, p_payment_date,
    p_amount, p_account_id, v_movement_id, p_notes, auth.uid(), p_request_id,
    case when v_account.payment_method = 'cash' then p_pos_shift_id else null end);
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_profile.company_id, p_branch_id, auth.uid(), 'customer_payment.create',
    'customer_payment', v_payment_id::text, jsonb_build_object('amount', p_amount,
      'customer_id', p_customer_id, 'account_id', p_account_id, 'pos_shift_id', p_pos_shift_id,
      'request_id', p_request_id, 'treasury_movement_id', v_movement_id));
  select balance into v_balance from public.customer_balance where customer_id = p_customer_id;
  return jsonb_build_object('id', v_payment_id, 'balance', v_balance, 'repeated', false);
end;
$$;
revoke all on function public.register_butcher_cashier_payment(uuid,uuid,uuid,date,numeric,uuid,uuid,text) from public, anon;
grant execute on function public.register_butcher_cashier_payment(uuid,uuid,uuid,date,numeric,uuid,uuid,text) to authenticated;
notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('308_cobros_clientes_cajero') on conflict do nothing;
