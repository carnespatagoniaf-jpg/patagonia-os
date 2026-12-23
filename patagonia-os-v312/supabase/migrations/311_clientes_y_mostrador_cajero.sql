-- 310 ya se aplicó en staging y producción. Se recupera la venta a cuenta
-- del cajero desde Clientes (como en main), manteniendo la venta desde Mostrador.
-- Registrar pagos y modificar movimientos históricos siguen vedados al cajero.
create or replace function public.cashier_customer_access()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case when p.role <> 'cashier' or
      coalesce(c.features, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
        'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then true
    else c.active and public.company_plan_allows('estandar')
      and 'clientes_cajero' = any(coalesce(c.features, '{}'))
      and not ('no:customers.manage' = any(coalesce(c.features, '{}')))
      and not ('customers.manage' = any(coalesce(p.denied_permissions, '{}')))
    end from public.profiles p join public.companies c on c.id=p.company_id
    where p.id=auth.uid() and p.active), false);
$$;
revoke all on function public.cashier_customer_access() from public, anon;
grant execute on function public.cashier_customer_access() to authenticated;

create or replace function public.cashier_customer_write_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
  v_company_id uuid;
  v_branch_id uuid;
begin
  select * into p from public.profiles where id=auth.uid() and active;
  if p.role is distinct from 'cashier' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  select features into f from public.companies where id=p.company_id and active;
  if not found or coalesce(f, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
      'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if not public.cashier_customer_access() then
    raise exception 'Clientes no está habilitado para tu usuario';
  end if;

  if tg_table_name = 'customer_charges' and tg_op = 'UPDATE'
      and current_setting('app.cashier_charge_address', true) = 'yes'
      and (to_jsonb(new) - 'delivery_address') = (to_jsonb(old) - 'delivery_address') then
    select company_id,branch_id into v_company_id,v_branch_id from public.customers
      where id=new.customer_id and active;
    if v_company_id = p.company_id and public.my_branch_allowed(v_branch_id) then return new; end if;
  end if;

  if tg_op = 'INSERT' and tg_table_name = 'customer_charges'
      and (current_setting('app.cashier_charge_items', true) = 'yes'
        or current_setting('app.pos_account_sale', true) = 'yes') then
    select company_id,branch_id into v_company_id,v_branch_id from public.customers
      where id=new.customer_id and active;
    if new.company_id = p.company_id and v_company_id = p.company_id
       and public.my_branch_allowed(v_branch_id) then return new; end if;
    raise exception 'Cliente o sucursal no autorizados';
  end if;
  if tg_op = 'INSERT' and tg_table_name = 'customer_charge_items'
      and (current_setting('app.cashier_charge_items', true) = 'yes'
        or current_setting('app.pos_account_sale', true) = 'yes') then
    select ch.company_id,c.branch_id into v_company_id,v_branch_id
      from public.customer_charges ch join public.customers c on c.id=ch.customer_id
      where ch.id=new.charge_id and ch.created_by=auth.uid() and c.active;
    if v_company_id = p.company_id and public.my_branch_allowed(v_branch_id) then return new; end if;
    raise exception 'Venta o sucursal no autorizada';
  end if;
  raise exception 'El cajero no puede crear clientes, registrar pagos ni editar o borrar movimientos';
end;
$$;
revoke all on function public.cashier_customer_write_guard() from public, anon, authenticated;
notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('311_clientes_y_mostrador_cajero') on conflict do nothing;
