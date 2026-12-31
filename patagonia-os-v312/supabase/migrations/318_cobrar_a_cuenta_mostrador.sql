-- Cobros de cuenta corriente desde Mostrador. Casilla independiente de venta a cuenta y Clientes.
-- No crea ventas ni modifica stock. El efectivo se vincula al turno para el arqueo.

create or replace function public.set_company_feature(p_company_id uuid, p_feature text, p_enabled boolean)
returns text[] language plpgsql security definer set search_path = public as $$
declare v_features text[];
begin
  if not public.am_i_platform_admin() then raise exception 'No autorizado'; end if;
  if p_feature is null or p_feature not in (
    'frigorifico','cuentas','gastos','reporte_ventas','ventas_detalle','paquetes',
    'venta_ruta','costo_parejo','traer_balanza','pedidos','sin_carniceria',
    'pedidos_tienda','productos_por_local','etiquetas_caja','precios_excel','freezer',
    'reparto','sistema_frigorifico','sistema_envasado','sistema_fiambreria',
    'sistema_supermercado','whatsapp','balanzas_v2','delivery','caja_primer_conteo',
    'qr_mercado_pago','clientes_cajero','clientes_cajero_pagos','cierre_transferencia_sola',
    'balanza_agrega_cualquiera','venta_cuenta_mostrador','cobro_cuenta_mostrador') then
    raise exception 'Pantalla inválida';
  end if;
  update public.companies
  set features = case when coalesce(p_enabled,false)
    then (select array(select distinct unnest(features || array[p_feature])))
    else array_remove(features,p_feature) end
  where id=p_company_id returning features into v_features;
  if not found then raise exception 'Cliente inválido'; end if;
  return v_features;
end;
$$;
revoke all on function public.set_company_feature(uuid,text,boolean) from public, anon;
grant execute on function public.set_company_feature(uuid,text,boolean) to authenticated;

create or replace function public.pos_customer_collection_allowed(p_branch_id uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare p public.profiles%rowtype; f text[];
begin
  select * into p from public.profiles where id=auth.uid() and active;
  if p.id is null or p.role not in ('owner','admin','cashier')
     or 'pos.sell' = any(coalesce(p.denied_permissions, '{}'))
     or 'pos.collect_customer' = any(coalesce(p.denied_permissions, '{}'))
     or not public.company_plan_allows('estandar') then return false; end if;
  select features into f from public.companies where id=p.company_id and active;
  if not found or 'cobro_cuenta_mostrador' <> all(coalesce(f, '{}'))
     or coalesce(f, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
       'sistema_envasado','sistema_fiambreria','sistema_supermercado']
     or coalesce(f, '{}') && array['no:pos.sell','no:pos.collect_customer'] then return false; end if;
  return exists(select 1 from public.branches b where b.id=p_branch_id
    and b.company_id=p.company_id and b.active) and public.my_branch_allowed(p_branch_id);
end;
$$;
revoke all on function public.pos_customer_collection_allowed(uuid) from public, anon, authenticated;

-- El cajero no necesita SELECT general sobre Clientes ni sobre su historial.
create or replace function public.list_pos_collection_customers(p_branch_id uuid)
returns table(id uuid, number integer, name text, phone text, balance numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_company_id uuid;
begin
  if not public.pos_customer_collection_allowed(p_branch_id) then raise exception 'Cobros a cuenta no habilitados'; end if;
  select company_id into v_company_id from public.profiles where profiles.id=auth.uid();
  return query
    select c.id,c.number,c.name,c.phone,
      coalesce(ch.total,0)-coalesce(pay.total,0)
    from public.customers c
    left join lateral (select sum(x.amount) total from public.customer_charges x
      where x.company_id=v_company_id and x.customer_id=c.id) ch on true
    left join lateral (select sum(x.amount) total from public.customer_payments x
      where x.company_id=v_company_id and x.customer_id=c.id) pay on true
    where c.company_id=v_company_id and c.branch_id=p_branch_id and c.active
    order by c.name,c.id;
end;
$$;
revoke all on function public.list_pos_collection_customers(uuid) from public, anon;
grant execute on function public.list_pos_collection_customers(uuid) to authenticated;

-- Conserva las reglas de 312 y 317 para fichas y ventas; agrega únicamente la
-- inserción del pago de Mostrador. Los demás permisos no cambian.
create or replace function public.cashier_customer_write_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
  v_company_id uuid;
  v_branch_id uuid;
  v_full_ok boolean;
  v_clientes_ok boolean;
  v_mostrador_ok boolean;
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
  -- El trigger también corre en customer_charges, que no tiene request_id.
  if tg_table_name='customer_payments' and tg_op='INSERT' then
    if current_setting('app.pos_customer_collection',true)='yes'
       and new.request_id is not null
       and new.company_id=p.company_id
       and public.pos_customer_collection_allowed(new.branch_id)
       and exists(select 1 from public.customers c where c.id=new.customer_id
         and c.company_id=p.company_id and c.branch_id=new.branch_id and c.active) then
      return new;
    end if;
  end if;
  v_full_ok := to_regprocedure('public.cashier_full_customers_access()') is not null
    and public.company_plan_allows('estandar')
    and 'clientes_cajero_pagos' = any(coalesce(f, '{}'))
    and not ('no:customers.manage' = any(coalesce(f, '{}')))
    and not ('customers.manage' = any(coalesce(p.denied_permissions, '{}')));
  if v_full_ok then
    if tg_table_name='customer_payments'
       and ('no:customers.payments' = any(coalesce(f, '{}'))
         or 'customers.payments' = any(coalesce(p.denied_permissions, '{}'))) then
      raise exception 'No tenés permiso para registrar, editar o borrar pagos';
    end if;
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  v_clientes_ok := 'clientes_cajero' = any(coalesce(f, '{}'))
    and not ('no:customers.manage' = any(coalesce(f, '{}')))
    and not ('customers.manage' = any(coalesce(p.denied_permissions, '{}')));
  v_mostrador_ok := 'venta_cuenta_mostrador' = any(coalesce(f, '{}'))
    and not ('no:pos.sell' = any(coalesce(f, '{}')))
    and not ('pos.sell' = any(coalesce(p.denied_permissions, '{}')));
  if not (v_clientes_ok or v_mostrador_ok) then
    raise exception 'Cuenta corriente no habilitada para tu usuario';
  end if;
  if tg_table_name='customer_charges' and tg_op='UPDATE' and v_clientes_ok
     and current_setting('app.cashier_charge_address',true)='yes'
     and (to_jsonb(new)-'delivery_address')=(to_jsonb(old)-'delivery_address') then
    select company_id,branch_id into v_company_id,v_branch_id from public.customers
      where id=new.customer_id and active;
    if v_company_id=p.company_id and public.my_branch_allowed(v_branch_id) then return new; end if;
  end if;
  if tg_op='INSERT' and tg_table_name='customer_charges'
     and ((v_clientes_ok and current_setting('app.cashier_charge_items',true)='yes')
       or (v_mostrador_ok and current_setting('app.pos_account_sale',true)='yes')) then
    select company_id,branch_id into v_company_id,v_branch_id from public.customers
      where id=new.customer_id and active;
    if new.company_id=p.company_id and v_company_id=p.company_id
       and public.my_branch_allowed(v_branch_id) then return new; end if;
    raise exception 'Cliente o sucursal no autorizados';
  end if;
  if tg_op='INSERT' and tg_table_name='customer_charge_items'
     and ((v_clientes_ok and current_setting('app.cashier_charge_items',true)='yes')
       or (v_mostrador_ok and current_setting('app.pos_account_sale',true)='yes')) then
    select ch.company_id,c.branch_id into v_company_id,v_branch_id
      from public.customer_charges ch join public.customers c on c.id=ch.customer_id
      where ch.id=new.charge_id and ch.created_by=auth.uid() and c.active;
    if v_company_id=p.company_id and public.my_branch_allowed(v_branch_id) then return new; end if;
  end if;
  raise exception 'El cajero no puede crear clientes, editar ni borrar movimientos anteriores';
end;
$$;
revoke all on function public.cashier_customer_write_guard() from public, anon, authenticated;

create or replace function public.register_pos_customer_collection(
  p_request_id uuid, p_customer_id uuid, p_branch_id uuid, p_pos_shift_id uuid,
  p_account_id uuid, p_amount numeric, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_company_id uuid;
  v_customer public.customers%rowtype;
  v_account public.treasury_accounts%rowtype;
  v_previous public.customer_payments%rowtype;
  v_balance numeric(14,2);
  v_payment_id uuid := gen_random_uuid();
  v_movement_id uuid;
  v_flag text := current_setting('app.pos_customer_collection',true);
  v_notes text := nullif(btrim(p_notes),'');
begin
  if not public.pos_customer_collection_allowed(p_branch_id) then raise exception 'Cobros a cuenta no habilitados'; end if;
  if p_request_id is null then raise exception 'Falta el identificador del cobro'; end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
     or p_amount>999999999999.99 then raise exception 'Ingresá un importe válido'; end if;
  if length(coalesce(v_notes,''))>1000 then raise exception 'La nota admite hasta 1000 caracteres'; end if;
  select company_id into v_company_id from public.profiles where id=auth.uid();
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into v_previous from public.customer_payments
    where company_id=v_company_id and request_id=p_request_id;
  if found then
    if v_previous.customer_id is distinct from p_customer_id or v_previous.branch_id is distinct from p_branch_id
       or v_previous.pos_shift_id is distinct from p_pos_shift_id or v_previous.account_id is distinct from p_account_id
       or v_previous.amount is distinct from p_amount or v_previous.notes is distinct from v_notes
       or v_previous.created_by is distinct from auth.uid() then
      raise exception 'Este identificador ya corresponde a otro cobro';
    end if;
    select coalesce(sum(x.amount),0) into v_balance from public.customer_charges x
      where x.company_id=v_company_id and x.customer_id=p_customer_id;
    v_balance := v_balance - coalesce((select sum(x.amount) from public.customer_payments x
      where x.company_id=v_company_id and x.customer_id=p_customer_id),0);
    return jsonb_build_object('id',v_previous.id,'balance',v_balance,'repeated',true);
  end if;
  -- FOR SHARE evita que el turno se cierre durante el cobro.
  perform 1 from public.pos_shifts s where s.id=p_pos_shift_id and s.company_id=v_company_id
    and s.branch_id=p_branch_id and s.status='open' for share;
  if not found then raise exception 'Abrí la caja de esta sucursal antes de cobrar'; end if;
  select * into v_customer from public.customers c where c.id=p_customer_id
    and c.company_id=v_company_id and c.branch_id=p_branch_id and c.active for update;
  if not found then raise exception 'Cliente inválido o de otra sucursal'; end if;
  select * into v_account from public.treasury_accounts a where a.id=p_account_id
    and a.company_id=v_company_id and a.active and a.cheque_role is null
    and not coalesce(a.is_safe,false) and a.payment_method is not null
    and (a.branch_id is null or a.branch_id=p_branch_id);
  if not found then raise exception 'Elegí una cuenta de cobro válida'; end if;
  select coalesce(sum(x.amount),0) into v_balance from public.customer_charges x
    where x.company_id=v_company_id and x.customer_id=p_customer_id;
  v_balance := v_balance - coalesce((select sum(x.amount) from public.customer_payments x
    where x.company_id=v_company_id and x.customer_id=p_customer_id),0);
  insert into public.treasury_movements(company_id,branch_id,account_id,direction,amount,
    movement_type,reference_type,reference_id,occurred_on,notes,created_by,pos_shift_id)
  values(v_company_id,p_branch_id,p_account_id,'in',p_amount,'cobro_cliente','customer',
    p_customer_id,public.today_ar(),coalesce(v_notes,'Cobro a cliente'),auth.uid(),p_pos_shift_id)
  returning id into v_movement_id;
  perform set_config('app.pos_customer_collection','yes',true);
  insert into public.customer_payments(id,company_id,branch_id,customer_id,payment_date,
    amount,account_id,treasury_movement_id,notes,created_by,request_id,pos_shift_id)
  values(v_payment_id,v_company_id,p_branch_id,p_customer_id,public.today_ar(),p_amount,
    p_account_id,v_movement_id,v_notes,auth.uid(),p_request_id,p_pos_shift_id);
  perform set_config('app.pos_customer_collection',coalesce(v_flag,''),true);
  insert into public.audit_log(company_id,branch_id,user_id,action,entity_type,entity_id,new_data)
  values(v_company_id,p_branch_id,auth.uid(),'customer_payment.create','customer_payment',v_payment_id::text,
    jsonb_build_object('amount',p_amount,'customer_id',p_customer_id,'account_id',p_account_id,
      'pos_shift_id',p_pos_shift_id,'request_id',p_request_id,'treasury_movement_id',v_movement_id));
  return jsonb_build_object('id',v_payment_id,'balance',v_balance-p_amount,'repeated',false);
end;
$$;
revoke all on function public.register_pos_customer_collection(uuid,uuid,uuid,uuid,uuid,numeric,text) from public, anon;
grant execute on function public.register_pos_customer_collection(uuid,uuid,uuid,uuid,uuid,numeric,text) to authenticated;

create or replace function public.list_pos_customer_collections(p_pos_shift_id uuid)
returns table(id uuid, customer_name text, account_name text, amount numeric, payment_method text)
language plpgsql stable security definer set search_path = public as $$
declare v_shift public.pos_shifts%rowtype; v_company_id uuid;
begin
  select * into v_shift from public.pos_shifts where pos_shifts.id=p_pos_shift_id;
  if not found or not public.pos_customer_collection_allowed(v_shift.branch_id) then
    raise exception 'Cobros a cuenta no habilitados';
  end if;
  select company_id into v_company_id from public.profiles where profiles.id=auth.uid();
  if v_shift.company_id<>v_company_id then raise exception 'Turno de otra empresa'; end if;
  return query select p.id,c.name,a.name,p.amount,a.payment_method
    from public.customer_payments p join public.customers c on c.id=p.customer_id
      join public.treasury_accounts a on a.id=p.account_id
    where p.company_id=v_company_id and p.pos_shift_id=p_pos_shift_id
    order by p.created_at,p.id;
end;
$$;
revoke all on function public.list_pos_customer_collections(uuid) from public, anon;
grant execute on function public.list_pos_customer_collections(uuid) to authenticated;

notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('318_cobrar_a_cuenta_mostrador') on conflict do nothing;
