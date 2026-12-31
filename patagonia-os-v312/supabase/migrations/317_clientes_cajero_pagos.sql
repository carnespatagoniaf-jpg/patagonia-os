-- 317: Pantalla a pedido 'clientes_cajero_pagos' (companies.features):
-- Habilita al cajero la pantalla completa de Clientes igual que el administrador
-- (consultar, cargar ventas a cuenta, saldo anterior, registrar/editar/borrar pagos,
-- crear/editar/dar de baja/eliminar clientes y cambiar número o lista de precios).
-- Funciona de forma independiente a 'clientes_cajero' (que sigue sin pagos ni edición).

create or replace function public.cashier_full_customers_access()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select c.active
    and public.company_plan_allows('estandar')
    and p.role = 'cashier'
    and 'clientes_cajero_pagos' = any(coalesce(c.features, '{}'))
    and not ('no:customers.manage' = any(coalesce(c.features, '{}')))
    and not ('customers.manage' = any(coalesce(p.denied_permissions, '{}')))
  from public.profiles p join public.companies c on c.id = p.company_id
  where p.id = auth.uid() and p.active), false);
$$;
revoke all on function public.cashier_full_customers_access() from public, anon, authenticated;

create or replace function public.cashier_customer_payments_access()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select public.cashier_full_customers_access()
    and not ('no:customers.payments' = any(coalesce(c.features, '{}')))
    and not ('customers.payments' = any(coalesce(p.denied_permissions, '{}')))
  from public.profiles p join public.companies c on c.id = p.company_id
  where p.id = auth.uid() and p.active), false);
$$;
revoke all on function public.cashier_customer_payments_access() from public, anon, authenticated;

create or replace function public.require_customer_manage_role()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if exists (
    select 1 from public.profiles
    where id = auth.uid() and active = true and role in ('owner', 'admin')
  ) or public.cashier_full_customers_access() then
    return;
  end if;
  raise exception 'No tenés permiso para esta acción. Pedíselo al dueño del negocio.';
end;
$$;
revoke all on function public.require_customer_manage_role() from public, anon, authenticated;

create or replace function public.require_customer_payment_role()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if exists (
    select 1 from public.profiles
    where id = auth.uid() and active = true and role in ('owner', 'admin')
  ) or public.cashier_customer_payments_access() then
    return;
  end if;
  raise exception 'No tenés permiso para esta acción. Pedíselo al dueño del negocio.';
end;
$$;
revoke all on function public.require_customer_payment_role() from public, anon, authenticated;

-- Lectura de Clientes: habilitada con 'clientes_cajero' o 'clientes_cajero_pagos'.
create or replace function public.cashier_customer_access()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case when p.role <> 'cashier' or
      coalesce(c.features, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
        'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then true
    else c.active and public.company_plan_allows('estandar')
      and ('clientes_cajero' = any(coalesce(c.features, '{}'))
        or 'clientes_cajero_pagos' = any(coalesce(c.features, '{}')))
      and not ('no:customers.manage' = any(coalesce(c.features, '{}')))
      and not ('customers.manage' = any(coalesce(p.denied_permissions, '{}')))
    end from public.profiles p join public.companies c on c.id=p.company_id
    where p.id=auth.uid() and p.active), false);
$$;
revoke all on function public.cashier_customer_access() from public, anon;
grant execute on function public.cashier_customer_access() to authenticated;

-- Escritura del cajero en Clientes:
-- - con 'clientes_cajero_pagos': permitido igual que admin (respetando denied_permissions de pagos).
-- - con 'clientes_cajero' (sin pagos): conserva exactamente las restricciones de la 312.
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

  v_full_ok := public.company_plan_allows('estandar')
    and 'clientes_cajero_pagos' = any(coalesce(f, '{}'))
    and not ('no:customers.manage' = any(coalesce(f, '{}')))
    and not ('customers.manage' = any(coalesce(p.denied_permissions, '{}')));
  if v_full_ok then
    if tg_table_name = 'customer_payments'
       and ('no:customers.payments' = any(coalesce(f, '{}'))
         or 'customers.payments' = any(coalesce(p.denied_permissions, '{}'))) then
      raise exception 'No tenés permiso para registrar, editar o borrar pagos';
    end if;
    if tg_op = 'DELETE' then return old; end if;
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

  if tg_table_name = 'customer_charges' and tg_op = 'UPDATE'
      and v_clientes_ok
      and current_setting('app.cashier_charge_address', true) = 'yes'
      and (to_jsonb(new) - 'delivery_address') = (to_jsonb(old) - 'delivery_address') then
    select company_id,branch_id into v_company_id,v_branch_id from public.customers
      where id=new.customer_id and active;
    if v_company_id = p.company_id and public.my_branch_allowed(v_branch_id) then return new; end if;
  end if;

  if tg_op = 'INSERT' and tg_table_name = 'customer_charges'
      and ((v_clientes_ok and current_setting('app.cashier_charge_items', true) = 'yes')
        or (v_mostrador_ok and current_setting('app.pos_account_sale', true) = 'yes')) then
    select company_id,branch_id into v_company_id,v_branch_id from public.customers
      where id=new.customer_id and active;
    if new.company_id = p.company_id and v_company_id = p.company_id
       and public.my_branch_allowed(v_branch_id) then return new; end if;
    raise exception 'Cliente o sucursal no autorizados';
  end if;
  if tg_op = 'INSERT' and tg_table_name = 'customer_charge_items'
      and ((v_clientes_ok and current_setting('app.cashier_charge_items', true) = 'yes')
        or (v_mostrador_ok and current_setting('app.pos_account_sale', true) = 'yes')) then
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

-- Panel de plataforma: admite 'clientes_cajero_pagos'.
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
    'balanza_agrega_cualquiera','venta_cuenta_mostrador') then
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
revoke all on function public.set_company_feature(uuid, text, boolean) from public, anon;
grant execute on function public.set_company_feature(uuid, text, boolean) to authenticated;

-- Remitos y fichas de carnicería: acepta también 'clientes_cajero_pagos'.
create or replace function public.butcher_remito_caller(p_branch_id uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
begin
  select * into p from public.profiles where id = auth.uid() and active;
  if p.id is null then raise exception 'Perfil inválido'; end if;
  select features into f from public.companies where id = p.company_id and active;
  if not found or coalesce(f, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
      'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado'] then
    raise exception 'Esta operación requiere una carnicería activa';
  end if;
  if coalesce(p.denied_permissions, '{}') @> array['customers.manage']
      or coalesce(f, '{}') @> array['no:customers.manage']
      or not (p.role in ('owner', 'admin')
        or (p.role = 'cashier' and ('clientes_cajero' = any(f) or 'clientes_cajero_pagos' = any(f)))) then
    raise exception 'No tenés permiso para esta acción';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = p.company_id and active)
      or not public.my_branch_allowed(p_branch_id) then raise exception 'Sucursal no autorizada'; end if;
  return p.company_id;
end;
$$;
revoke all on function public.butcher_remito_caller(uuid) from public, anon, authenticated;

-- Cambiar número correlativo de cliente: permitido también al cajero con 'clientes_cajero_pagos'.
create or replace function public.customers_keep_number()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
begin
  if new.number is not distinct from old.number then return new; end if;
  select * into p from public.profiles where id = auth.uid() and active;
  select features into f from public.companies where id = old.company_id and active;
  if p.id is null or p.company_id <> old.company_id
      or not (p.role in ('owner', 'admin') or (p.role = 'cashier' and 'clientes_cajero_pagos' = any(coalesce(f, '{}'))))
      or new.company_id <> old.company_id or not found
      or coalesce(f, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
          'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado']
      or coalesce(p.denied_permissions, '{}') @> array['customers.manage']
      or coalesce(f, '{}') @> array['no:customers.manage']
      or not public.my_branch_allowed(old.branch_id) then
    raise exception 'No tenés permiso para cambiar el número de cliente';
  end if;
  if new.number is null or new.number < 1 then raise exception 'El número de cliente debe ser positivo'; end if;
  perform pg_advisory_xact_lock(hashtext('customers_number:' || old.company_id::text));
  if exists (select 1 from public.customers where company_id = old.company_id
      and number = new.number and id <> old.id) then
    raise exception 'Ya existe un cliente con ese número';
  end if;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (old.company_id, old.branch_id, auth.uid(), 'customer.number_update', 'customer', old.id::text,
    jsonb_build_object('number_from', old.number, 'number_to', new.number));
  return new;
end;
$$;
revoke all on function public.customers_keep_number() from public, anon, authenticated;

-- Eliminar cliente: permitido también al cajero con 'clientes_cajero_pagos'.
create or replace function public.delete_customer(p_customer_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_role text;
  v_customer public.customers%rowtype;
  v_result text;
begin
  perform public.require_plan('estandar');
  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;
  select company_id, role into v_company_id, v_role from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;
  if v_role not in ('owner', 'admin') and not public.cashier_full_customers_access() then
    raise exception 'Solo el dueño o un administrador elimina clientes';
  end if;

  select * into v_customer from public.customers where id = p_customer_id and company_id = v_company_id for update;
  if v_customer.id is null then
    raise exception 'Cliente inválido';
  end if;

  if exists (select 1 from public.customer_charges where customer_id = v_customer.id)
     or exists (select 1 from public.customer_payments where customer_id = v_customer.id) then
    update public.customers set active = false where id = v_customer.id;
    v_result := 'deactivated';
  else
    delete from public.customers where id = v_customer.id;
    v_result := 'deleted';
  end if;

  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, old_data)
  values (v_company_id, v_user_id, 'customer.' || v_result, 'customer', v_customer.id::text,
          jsonb_build_object('name', v_customer.name, 'number', v_customer.number));
  return v_result;
end;
$$;
revoke all on function public.delete_customer(uuid) from public, anon;
grant execute on function public.delete_customer(uuid) to authenticated;

-- Asignar lista de precios a un cliente: permitido también al cajero con 'clientes_cajero_pagos'.
create or replace function public.set_customer_price_list(p_customer_id uuid, p_list_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Usuario no autenticado';
  end if;
  select * into v_profile from public.profiles where id = auth.uid() and active = true;
  if not found then
    raise exception 'Perfil inválido';
  end if;
  if v_profile.role not in ('owner', 'admin') and not public.cashier_full_customers_access() then
    raise exception 'No tenés permiso para esta acción';
  end if;
  if p_list_id is not null and not exists (select 1 from public.price_lists where id = p_list_id and company_id = v_profile.company_id and active) then
    raise exception 'Lista inválida';
  end if;
  update public.customers set price_list_id = p_list_id
  where id = p_customer_id and company_id = v_profile.company_id;
  if not found then
    raise exception 'Cliente inválido';
  end if;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_profile.company_id, v_profile.id, 'customer.price_list', 'customer', p_customer_id::text, jsonb_build_object('price_list_id', p_list_id));
end;
$$;
revoke all on function public.set_customer_price_list(uuid, uuid) from public, anon;
grant execute on function public.set_customer_price_list(uuid, uuid) to authenticated;

-- Editar y borrar ventas/pagos de clientes (definiciones completas: conservan require_plan de la 101,
-- el FOR UPDATE de la 182 y los triggers de auditoría de la 176b).
create or replace function public.update_customer_charge(
  p_charge_id uuid,
  p_charge_date date,
  p_amount numeric,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
begin
  perform public.require_customer_manage_role();
  perform public.require_plan('estandar');

  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id
  from public.profiles
  where id = v_user_id and active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'El monto debe ser mayor que cero';
  end if;

  if p_reason is null or length(trim(p_reason)) = 0 then
    raise exception 'El motivo es obligatorio';
  end if;

  update public.customer_charges
  set charge_date = p_charge_date, amount = p_amount, reason = trim(p_reason)
  where id = p_charge_id and company_id = v_company_id;

  if not found then
    raise exception 'Cargo inválido';
  end if;

  return jsonb_build_object('id', p_charge_id);
end;
$$;
revoke all on function public.update_customer_charge(uuid, date, numeric, text) from public, anon;
grant execute on function public.update_customer_charge(uuid, date, numeric, text) to authenticated;

create or replace function public.delete_customer_charge(p_charge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_movement record;
begin
  perform public.require_customer_manage_role();
  perform public.require_plan('estandar');

  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id
  from public.profiles
  where id = v_user_id and active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  perform 1 from public.customer_charges where id = p_charge_id and company_id = v_company_id for update;
  if not found then
    raise exception 'Cargo inválido';
  end if;

  for v_movement in
    select branch_id, product_id, quantity
    from public.inventory_movements
    where reference_type = 'customer_charge' and reference_id = p_charge_id and company_id = v_company_id
  loop
    insert into public.inventory_movements (
      company_id, branch_id, product_id, movement_type, quantity,
      reference_type, reference_id, reason, created_by
    ) values (
      v_company_id, v_movement.branch_id, v_movement.product_id, 'customer_charge_void', -v_movement.quantity,
      'customer_charge_void', p_charge_id, 'Se borró la entrega a cliente', v_user_id
    );
  end loop;

  delete from public.customer_charges where id = p_charge_id and company_id = v_company_id;

  return jsonb_build_object('id', p_charge_id);
end;
$$;
revoke all on function public.delete_customer_charge(uuid) from public, anon;
grant execute on function public.delete_customer_charge(uuid) to authenticated;

create or replace function public.update_customer_payment(
  p_payment_id uuid,
  p_payment_date date,
  p_amount numeric,
  p_account_id uuid,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_customer_id uuid;
  v_movement_id uuid;
begin
  perform public.require_customer_payment_role();
  perform public.require_plan('estandar');

  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id
  from public.profiles
  where id = v_user_id and active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'El monto debe ser mayor que cero';
  end if;

  if not exists (
    select 1 from public.treasury_accounts where id = p_account_id and company_id = v_company_id
  ) then
    raise exception 'Cuenta de tesorería inválida';
  end if;

  select customer_id, treasury_movement_id into v_customer_id, v_movement_id
  from public.customer_payments
  where id = p_payment_id and company_id = v_company_id
  for update;

  if v_customer_id is null then
    raise exception 'Pago inválido';
  end if;

  update public.customer_payments
  set payment_date = p_payment_date, amount = p_amount, account_id = p_account_id, notes = p_notes
  where id = p_payment_id;

  if v_movement_id is not null then
    update public.treasury_movements
    set amount = p_amount, account_id = p_account_id, occurred_on = p_payment_date,
        notes = coalesce(p_notes, 'Cobro a cliente')
    where id = v_movement_id;
  end if;

  return jsonb_build_object('id', p_payment_id);
end;
$$;
revoke all on function public.update_customer_payment(uuid, date, numeric, uuid, text) from public, anon;
grant execute on function public.update_customer_payment(uuid, date, numeric, uuid, text) to authenticated;

create or replace function public.delete_customer_payment(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_movement_id uuid;
begin
  perform public.require_customer_payment_role();
  perform public.require_plan('estandar');

  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id
  from public.profiles
  where id = v_user_id and active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  select treasury_movement_id into v_movement_id
  from public.customer_payments
  where id = p_payment_id and company_id = v_company_id
  for update;

  if not found then
    raise exception 'Pago inválido';
  end if;

  delete from public.customer_payments where id = p_payment_id;

  if v_movement_id is not null then
    delete from public.treasury_movements where id = v_movement_id;
  end if;

  return jsonb_build_object('id', p_payment_id);
end;
$$;
revoke all on function public.delete_customer_payment(uuid) from public, anon;
grant execute on function public.delete_customer_payment(uuid) to authenticated;

notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('317_clientes_cajero_pagos') on conflict do nothing;
