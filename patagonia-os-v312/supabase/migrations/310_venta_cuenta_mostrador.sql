-- La venta a cuenta se carga desde Mostrador, sin pos_sales ni pagos.
-- 308 y 309 ya se aplicaron en staging: se desactiva la RPC de cobro de 308 sin borrar datos históricos.
-- Se conserva EXECUTE sobre cashier_customer_access para la búsqueda desde Mostrador.
drop function if exists public.register_butcher_cashier_payment(uuid,uuid,uuid,date,numeric,uuid,uuid,text);

-- La lectura para elegir un cliente depende de la función de venta, no del
-- permiso de cobros que usaba la migración anterior.
create or replace function public.cashier_customer_access()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case when p.role <> 'cashier' or
      coalesce(c.features, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
        'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then true
    else c.active and public.company_plan_allows('estandar')
      and 'clientes_cajero' = any(coalesce(c.features, '{}'))
      and not ('no:customers.manage' = any(coalesce(c.features, '{}')))
      and not ('no:pos.sell' = any(coalesce(c.features, '{}')))
      and not ('pos.sell' = any(coalesce(p.denied_permissions, '{}')))
    end from public.profiles p join public.companies c on c.id=p.company_id
    where p.id=auth.uid() and p.active), false);
$$;
revoke all on function public.cashier_customer_access() from public, anon;
grant execute on function public.cashier_customer_access() to authenticated;

alter table public.customer_charges add column if not exists pos_shift_id uuid references public.pos_shifts(id);
alter table public.customer_charges add column if not exists idempotency_key uuid;
alter table public.customer_charges add column if not exists request_payload jsonb;
create unique index if not exists customer_charges_company_idempotency
  on public.customer_charges(company_id,idempotency_key) where idempotency_key is not null;
create index if not exists customer_charges_pos_shift_id_idx on public.customer_charges(pos_shift_id)
  where pos_shift_id is not null;
alter table public.customer_charge_items add column if not exists discount_amount numeric(14,2) not null default 0;

-- En carnicerías el cajero lee los clientes existentes para elegirlos en Mostrador.
-- Las escrituras antiguas de Clientes quedan solo para dueño y administrador.
create or replace function public.cashier_customer_write_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare p public.profiles%rowtype; f text[];
begin
  select * into p from public.profiles where id = auth.uid() and active;
  if p.role is distinct from 'cashier' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  select features into f from public.companies where id = p.company_id and active;
  if not found or coalesce(f, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
      'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_table_name = 'customer_charges' and tg_op = 'INSERT'
      and current_setting('app.pos_account_sale', true) = 'yes' then return new; end if;
  if tg_table_name = 'customer_charge_items' and tg_op = 'INSERT'
      and current_setting('app.pos_account_sale', true) = 'yes' then return new; end if;
  raise exception 'El cajero solo puede cargar ventas a cuenta desde Mostrador';
end;
$$;
revoke all on function public.cashier_customer_write_guard() from public, anon, authenticated;
create trigger customer_charge_items_cashier_write before insert or update or delete on public.customer_charge_items
  for each row execute function public.cashier_customer_write_guard();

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
  if v_profile.role not in ('cashier','owner','admin')
     or 'pos.sell' = any(coalesce(v_profile.denied_permissions, '{}')) then
    raise exception 'No tenés permiso para esta venta';
  end if;
  perform public.require_plan('estandar');
  select features into v_features from public.companies where id = v_profile.company_id and active;
  if not found or not ('clientes_cajero' = any(coalesce(v_features, '{}')))
     or 'no:customers.manage' = any(coalesce(v_features, '{}'))
     or 'no:pos.sell' = any(coalesce(v_features, '{}'))
     or coalesce(v_features, '{}') && array['sin_carniceria','reparto','sistema_frigorifico',
       'sistema_envasado','sistema_fiambreria','sistema_supermercado'] then
    raise exception 'Venta a cuenta no habilitada para esta carnicería';
  end if;
  if v_profile.role = 'cashier' and not public.cashier_customer_access() then
    raise exception 'No tenés permiso para vender a cuenta';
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
revoke all on function public.create_pos_account_sale(uuid,uuid,uuid,jsonb,numeric,numeric,uuid) from public, anon;
grant execute on function public.create_pos_account_sale(uuid,uuid,uuid,jsonb,numeric,numeric,uuid) to authenticated;
notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('310_venta_cuenta_mostrador') on conflict do nothing;
