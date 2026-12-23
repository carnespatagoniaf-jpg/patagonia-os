-- 310 ya se aplicó en staging y producción; 311 también se aplicó en staging.
-- Cada función tiene ahora su propia casilla: clientes_cajero abre Clientes;
-- venta_cuenta_mostrador consulta nombres y vende desde caja.
-- Registrar pagos y modificar movimientos históricos siguen vedados al cajero.
create or replace function public.cashier_customer_write_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
  v_company_id uuid;
  v_branch_id uuid;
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

-- La casilla nueva se administra desde el mismo panel de plataforma.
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
    'qr_mercado_pago','clientes_cajero','cierre_transferencia_sola',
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

-- Mostrador obtiene únicamente los datos necesarios para elegir al cliente.
-- La casilla no abre las tablas de saldos, pagos ni movimientos al cajero.
create or replace function public.list_pos_account_customers(p_branch_id uuid)
returns table(id uuid, branch_id uuid, number integer, name text, phone text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_features text[];
begin
  select * into v_profile from public.profiles where profiles.id=auth.uid() and active;
  if v_profile.id is null or v_profile.role not in ('cashier','owner','admin')
     or 'pos.sell' = any(coalesce(v_profile.denied_permissions, '{}')) then
    raise exception 'No tenés permiso para vender desde Mostrador';
  end if;
  perform public.require_plan('estandar');
  select features into v_features from public.companies
    where companies.id=v_profile.company_id and active;
  if not found or not ('venta_cuenta_mostrador' = any(coalesce(v_features, '{}')))
     or 'no:pos.sell' = any(coalesce(v_features, '{}'))
     or coalesce(v_features, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
       'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then
    raise exception 'Venta a cuenta no habilitada para esta carnicería';
  end if;
  if not exists (select 1 from public.branches b where b.id=p_branch_id
      and b.company_id=v_profile.company_id and b.active)
      or not public.my_branch_allowed(p_branch_id) then
    raise exception 'Sucursal no autorizada';
  end if;
  return query select c.id,c.branch_id,c.number,c.name,c.phone
    from public.customers c where c.company_id=v_profile.company_id
      and c.branch_id=p_branch_id and c.active order by c.name,c.id;
end;
$$;
revoke all on function public.list_pos_account_customers(uuid) from public, anon;
grant execute on function public.list_pos_account_customers(uuid) to authenticated;

-- Misma operación atómica de 310, ahora protegida por la casilla independiente de Mostrador.
create or replace function public.create_pos_account_sale(
  p_customer_id uuid, p_branch_id uuid, p_pos_shift_id uuid, p_items jsonb,
  p_adjustment numeric, p_total numeric, p_idempotency_key uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_features text[];
  v_shift public.pos_shifts%rowtype;
  v_customer public.customers%rowtype;
  v_existing public.customer_charges%rowtype;
  v_product public.products%rowtype;
  v_item jsonb;
  v_payload jsonb;
  v_id uuid := gen_random_uuid();
  v_qty numeric;
  v_price numeric;
  v_discount numeric;
  v_line numeric;
  v_sum numeric := 0;
  v_name text;
  v_reason text := '';
  v_flag text := current_setting('app.pos_account_sale', true);
begin
  select * into v_profile from public.profiles where id = auth.uid() and active;
  if v_profile.id is null or v_profile.role not in ('cashier','owner','admin')
     or 'pos.sell' = any(coalesce(v_profile.denied_permissions, '{}')) then
    raise exception 'No tenés permiso para esta venta';
  end if;
  perform public.require_plan('estandar');
  select features into v_features from public.companies where id = v_profile.company_id and active;
  if not found or not ('venta_cuenta_mostrador' = any(coalesce(v_features, '{}')))
     or 'no:pos.sell' = any(coalesce(v_features, '{}'))
     or coalesce(v_features, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
       'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then
    raise exception 'Venta a cuenta no habilitada para esta carnicería';
  end if;
  if p_idempotency_key is null then raise exception 'Falta el identificador de la venta'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El ticket no tiene productos';
  end if;
  if p_total is null or p_total <= 0 or p_total <> round(p_total, 2)
     or p_adjustment is null or abs(p_adjustment) > 999999999999 then
    raise exception 'Total inválido';
  end if;
  if p_adjustment <> 0 and not ('ventas_detalle' = any(coalesce(v_features, '{}'))) then
    raise exception 'El descuento o recargo del ticket no está habilitado para esta empresa';
  end if;
  v_payload := jsonb_build_object('customer',p_customer_id,'branch',p_branch_id,'shift',p_pos_shift_id,
    'items',p_items,'adjustment',p_adjustment,'total',p_total);
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));
  select * into v_existing from public.customer_charges
    where company_id = v_profile.company_id and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.request_payload is distinct from v_payload then
      raise exception 'Esta clave ya corresponde a otra venta';
    end if;
    return jsonb_build_object('id',v_existing.id,'amount',v_existing.amount,'repeated',true);
  end if;
  if not exists (select 1 from public.branches where id=p_branch_id and company_id=v_profile.company_id and active)
     or not public.my_branch_allowed(p_branch_id) then raise exception 'Sucursal no autorizada'; end if;
  select * into v_shift from public.pos_shifts where id=p_pos_shift_id and company_id=v_profile.company_id
    and branch_id=p_branch_id and status='open' for share;
  if not found then raise exception 'El turno de Mostrador está cerrado o pertenece a otra sucursal'; end if;
  select * into v_customer from public.customers where id=p_customer_id and company_id=v_profile.company_id and active for share;
  if not found then raise exception 'Cliente inválido o de otra empresa'; end if;
  if v_customer.branch_id is distinct from p_branch_id then
    raise exception 'El cliente pertenece a otra sucursal';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if v_item ?| array['scale_ticket','scale_amount','scale_code','package_code','source'] then
      raise exception 'Este ticket especial todavía no admite venta a cuenta';
    end if;
    v_qty := (v_item->>'quantity')::numeric;
    v_price := (v_item->>'unit_price')::numeric;
    v_discount := coalesce((v_item->>'discount_amount')::numeric,0);
    if v_qty <= 0 or v_qty > 999999 or v_qty <> round(v_qty,3)
       or v_price < 0 or v_price > 999999999 or v_price <> round(v_price,2)
       or v_discount < 0 or v_discount > v_qty*v_price or v_discount <> round(v_discount,2) then
      raise exception 'Cantidad, precio o descuento inválido';
    end if;
    if v_item ? 'product_id' then
      select * into v_product from public.products where id=(v_item->>'product_id')::uuid
        and company_id=v_profile.company_id and active for update;
      if not found then raise exception 'Producto inválido'; end if;
      v_name := v_product.name;
    else
      v_name := nullif(btrim(v_item->>'description'),'');
      if v_name is null then raise exception 'Falta la descripción del artículo'; end if;
    end if;
    v_line := round(v_qty*v_price-v_discount,2);
    v_sum := v_sum + v_line;
    v_reason := concat_ws(', ',nullif(v_reason,''),v_name);
  end loop;
  if round(v_sum + p_adjustment) <> p_total then
    raise exception 'El total del ticket cambió; revisalo antes de confirmar';
  end if;

  perform set_config('app.pos_account_sale','yes',true);
  insert into public.customer_charges(id,company_id,customer_id,charge_date,amount,reason,created_by,
    pos_shift_id,idempotency_key,request_payload)
  values(v_id,v_profile.company_id,p_customer_id,public.today_ar(),p_total,left(v_reason,1000),auth.uid(),
    p_pos_shift_id,p_idempotency_key,v_payload);
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'quantity')::numeric;
    v_price := (v_item->>'unit_price')::numeric;
    v_discount := coalesce((v_item->>'discount_amount')::numeric,0);
    insert into public.customer_charge_items(charge_id,product_id,description,quantity,unit_price,line_total,discount_amount)
    values(v_id,(v_item->>'product_id')::uuid,
      case when v_item ? 'product_id' then (select name from public.products where id=(v_item->>'product_id')::uuid)
        else btrim(v_item->>'description') end,
      v_qty,v_price,round(v_qty*v_price-v_discount,2),v_discount);
    if v_item ? 'product_id' then
      insert into public.inventory_movements(company_id,branch_id,product_id,movement_type,quantity,
        reference_type,reference_id,reason,created_by)
      values(v_profile.company_id,p_branch_id,(v_item->>'product_id')::uuid,'venta_cuenta_corriente',-v_qty,
        'customer_charge',v_id,'Venta a cuenta desde Mostrador',auth.uid());
    end if;
  end loop;
  perform set_config('app.pos_account_sale',coalesce(v_flag,''),true);
  insert into public.audit_log(company_id,branch_id,user_id,action,entity_type,entity_id,new_data)
  values(v_profile.company_id,p_branch_id,auth.uid(),'pos_account_sale.create','customer_charge',v_id::text,
    jsonb_build_object('customer_id',p_customer_id,'pos_shift_id',p_pos_shift_id,'total',p_total,
      'idempotency_key',p_idempotency_key,'items',p_items));
  return jsonb_build_object('id',v_id,'amount',p_total,'repeated',false);
end;
$$;
notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('312_clientes_mostrador_funciones_separadas') on conflict do nothing;
