-- Permite registrar en cuenta corriente las etiquetas de balanza que Mostrador ya puede cobrar.
-- El importe impreso se conserva separado del precio unitario redondeado; se usa para el total exacto.
alter table public.customer_charge_items add column if not exists source text;
alter table public.customer_charge_items add column if not exists scale_tickets integer;
alter table public.customer_charge_items add column if not exists scale_amount numeric(14,2);
alter table public.customer_charge_items add column if not exists scale_ticket text;
alter table public.customer_charge_items add column if not exists list_discount numeric(14,2) not null default 0;
alter table public.customer_charge_items add constraint customer_charge_items_scale_source_check
  check (source is null or source in ('scale','scale_total')) not valid;
alter table public.customer_charge_items add constraint customer_charge_items_scale_tickets_check
  check (scale_tickets is null or scale_tickets > 0) not valid;
create index if not exists customer_charge_items_scale_ticket_idx
  on public.customer_charge_items(scale_ticket) where scale_ticket is not null;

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

  -- Un mismo identificador de balanza no se registra dos veces, tampoco si la venta anterior fue cobrada.
  for v_item in select value from jsonb_array_elements(p_items) loop
    if nullif(btrim(v_item->>'scale_ticket'),'') is not null then
      perform pg_advisory_xact_lock(hashtextextended(v_profile.company_id::text || '|' || (v_item->>'scale_ticket'),0));
      if exists (
        select 1 from public.pos_sale_items psi join public.pos_sales ps on ps.id=psi.sale_id
        where ps.company_id=v_profile.company_id and ps.voided_at is null
          and psi.scale_ticket=v_item->>'scale_ticket'
      ) or exists (
        select 1 from public.customer_charge_items cci
        join public.customer_charges cc on cc.id=cci.charge_id
        where cc.company_id=v_profile.company_id and cci.scale_ticket=v_item->>'scale_ticket'
      ) then
        raise exception 'Ese ticket de la balanza ya se registró';
      end if;
    end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if v_item ?| array['scale_code','package_code'] then
      raise exception 'Este tipo de ticket todavía no admite venta a cuenta';
    end if;
    if (v_item ? 'source' and v_item->>'source' not in ('scale','scale_total'))
       or (v_item ? 'scale_tickets' and (v_item->>'source' is null or (v_item->>'scale_tickets')::integer < 1))
       or (v_item ? 'scale_ticket' and not (v_item ? 'scale_amount'))
       or (v_item ? 'charged_amount' and not (v_item ? 'scale_amount'))
       or (v_item ? 'list_discount' and v_item->>'source' is null) then
      raise exception 'Datos de balanza inválidos';
    end if;
    if v_item ? 'list_discount' and (abs((v_item->>'list_discount')::numeric) > 999999999
       or (v_item->>'list_discount')::numeric <> round((v_item->>'list_discount')::numeric,2)) then
      raise exception 'Diferencia de precio de balanza inválida';
    end if;
    if v_item ? 'scale_amount' then
      if not (v_item ? 'product_id') or not (v_item ? 'charged_amount')
         or v_item->>'source' is distinct from 'scale'
         or nullif(btrim(v_item->>'scale_ticket'),'') is null
         or (v_item->>'scale_amount') is null or (v_item->>'charged_amount') is null
         or (v_item->>'scale_amount')::numeric <= 0
         or (v_item->>'scale_amount')::numeric <> round((v_item->>'scale_amount')::numeric,2)
         or (v_item->>'charged_amount')::numeric <= 0
         or (v_item->>'charged_amount')::numeric <> round((v_item->>'charged_amount')::numeric,2) then
        raise exception 'Importe o ticket de balanza inválido';
      end if;
    end if;
    v_qty := (v_item->>'quantity')::numeric;
    v_price := (v_item->>'unit_price')::numeric;
    v_discount := coalesce((v_item->>'discount_amount')::numeric,0);
    if v_qty <= 0 or v_qty > 999999 or v_qty <> round(v_qty,3)
       or v_price < 0 or v_price > 999999999 or v_price <> round(v_price,2)
       or v_discount < 0 or v_discount > coalesce((v_item->>'charged_amount')::numeric,v_qty*v_price)
       or v_discount <> round(v_discount,2) then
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
    v_line := round(coalesce((v_item->>'charged_amount')::numeric,v_qty*v_price)-v_discount,2);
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
    insert into public.customer_charge_items(charge_id,product_id,description,quantity,unit_price,line_total,discount_amount,
      source,scale_tickets,scale_amount,scale_ticket,list_discount)
    values(v_id,(v_item->>'product_id')::uuid,
      case when v_item ? 'product_id' then (select name from public.products where id=(v_item->>'product_id')::uuid)
        else btrim(v_item->>'description') end,
      v_qty,v_price,round(coalesce((v_item->>'charged_amount')::numeric,v_qty*v_price)-v_discount,2),v_discount,
      v_item->>'source',case when v_item ? 'source' then coalesce((v_item->>'scale_tickets')::integer,1) end,
      (v_item->>'scale_amount')::numeric,nullif(btrim(v_item->>'scale_ticket'),''),coalesce((v_item->>'list_discount')::numeric,0));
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

-- El control de cierre compara contra la balanza también lo entregado a cuenta.
create or replace function public.scale_control_totals(p_shift_ids uuid[])
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with items as (
    select i.quantity, i.unit_price, coalesce(i.list_discount, 0) as list_discount,
           coalesce(i.scale_tickets, 1) as tickets, i.source, s.voided_at, pr.unit
    from public.pos_sale_items i
    join public.pos_sales s on s.id = i.sale_id
    left join public.products pr on pr.id = i.product_id
    where s.pos_shift_id = any(p_shift_ids) and i.source is not null
    union all
    select i.quantity, (i.line_total + i.discount_amount) / i.quantity as unit_price,
           i.list_discount,
           coalesce(i.scale_tickets, 1) as tickets, i.source, null::timestamptz as voided_at, pr.unit
    from public.customer_charge_items i
    join public.customer_charges c on c.id = i.charge_id
    left join public.products pr on pr.id = i.product_id
    where c.pos_shift_id = any(p_shift_ids) and i.source is not null
  )
  select jsonb_build_object(
    'system_amount', coalesce((select round(sum(quantity * unit_price + list_discount), 2) from items where voided_at is null), 0),
    'list_discount', coalesce((select round(sum(list_discount), 2) from items where voided_at is null), 0),
    'list_discount_tickets', coalesce((select sum(tickets) from items where voided_at is null and list_discount <> 0), 0),
    'system_kg', coalesce((select round(sum(quantity), 3) from items where voided_at is null and source = 'scale' and unit = 'kg'), 0),
    'system_tickets', coalesce((select sum(tickets) from items where voided_at is null), 0),
    'voided_amount',
      coalesce((select round(sum(amount), 2) from public.scale_ticket_voids where pos_shift_id = any(p_shift_ids)), 0)
      + coalesce((select round(sum(quantity * unit_price + list_discount), 2) from items where voided_at is not null), 0),
    'voided_kg',
      coalesce((select round(sum(weight_kg), 3) from public.scale_ticket_voids where pos_shift_id = any(p_shift_ids)), 0)
      + coalesce((select round(sum(quantity), 3) from items where voided_at is not null and source = 'scale' and unit = 'kg'), 0),
    'voided_tickets',
      coalesce((select count(*) from public.scale_ticket_voids where pos_shift_id = any(p_shift_ids)), 0)
      + coalesce((select sum(tickets) from items where voided_at is not null), 0)
  );
$function$;
revoke all on function public.scale_control_totals(uuid[]) from public, anon, authenticated;

-- El escáner detecta tickets ya registrados tanto al contado como a cuenta.
create or replace function public.charged_pos_scale_ticket_keys(p_keys text[])
returns text[] language plpgsql stable security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_result text[];
begin
  select * into v_profile from public.profiles where id=auth.uid() and active;
  if v_profile.id is null or v_profile.role not in ('cashier','owner','admin')
     or 'pos.sell' = any(coalesce(v_profile.denied_permissions,'{}')) then
    raise exception 'No tenés permiso para consultar tickets de balanza';
  end if;
  if coalesce(cardinality(p_keys),0) > 10000 then raise exception 'Demasiados tickets'; end if;
  select coalesce(array_agg(distinct key), '{}') into v_result from (
    select psi.scale_ticket as key from public.pos_sale_items psi
      join public.pos_sales ps on ps.id=psi.sale_id
      where ps.company_id=v_profile.company_id and ps.voided_at is null and psi.scale_ticket=any(p_keys)
    union
    select cci.scale_ticket as key from public.customer_charge_items cci
      join public.customer_charges cc on cc.id=cci.charge_id
      where cc.company_id=v_profile.company_id and cci.scale_ticket=any(p_keys)
  ) used;
  return v_result;
end;
$$;
revoke all on function public.charged_pos_scale_ticket_keys(text[]) from public, anon;
grant execute on function public.charged_pos_scale_ticket_keys(text[]) to authenticated;

-- La advertencia por mismo producto y peso también contempla ventas a cuenta de otras cajas.
create or replace function public.find_scale_ticket_sale(p_pos_shift_id uuid, p_product_id uuid, p_weight_kg numeric, p_amount numeric)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_ctx record;
  v_row jsonb;
begin
  select * into v_ctx from public.scale_control_caller(p_pos_shift_id);
  select jsonb_build_object('sale_id', x.id, 'created_at', x.created_at,
           'amount', x.amount, 'by', coalesce(e.full_name, p.full_name)) into v_row
  from (
    select ps.id, ps.created_at, i.line_total as amount, i.quantity, i.source, i.product_id,
           i.quantity*i.unit_price as gross_amount, ps.pos_shift_id, ps.company_id, ps.created_by
      from public.pos_sale_items i join public.pos_sales ps on ps.id=i.sale_id
      where ps.voided_at is null
    union all
    select cc.id, cc.created_at, i.line_total, i.quantity, i.source, i.product_id,
           i.line_total+i.discount_amount, cc.pos_shift_id, cc.company_id, cc.created_by
      from public.customer_charge_items i join public.customer_charges cc on cc.id=i.charge_id
      where cc.pos_shift_id is not null
  ) x
  join public.pos_shifts s on s.id=x.pos_shift_id
  left join public.employees e on e.id=s.cashier_employee_id
  left join public.profiles p on p.id=x.created_by
  where x.company_id=v_ctx.company_id
    and x.pos_shift_id=any(public.scale_control_window(p_pos_shift_id))
    and (
      (p_product_id is not null and p_weight_kg is not null and x.source='scale'
        and x.product_id=p_product_id and abs(x.quantity-p_weight_kg)<0.0005)
      or (p_product_id is null and p_amount is not null and x.source='scale_total'
        and abs(x.gross_amount-p_amount)<0.01)
    )
  order by x.created_at desc limit 1;
  return v_row;
end;
$$;
revoke all on function public.find_scale_ticket_sale(uuid,uuid,numeric,numeric) from public, anon;
grant execute on function public.find_scale_ticket_sale(uuid,uuid,numeric,numeric) to authenticated;
notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('316_venta_cuenta_balanza') on conflict do nothing;

