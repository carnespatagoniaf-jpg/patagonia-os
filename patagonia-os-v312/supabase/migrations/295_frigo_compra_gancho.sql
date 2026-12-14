-- 295: Frigorífico, compra de medias en el gancho (pedido del dueño 14/12/2026, cliente que trabaja medias reses).
--
-- Hasta ahora las medias entraban solo por faena (DT → frigo_slaughter). Un cliente que compra medias en el gancho a
-- otro frigorífico (ej. 30 medias, cada una con sus kilos) no tenía cómo cargarlas una por una.
--
-- Ahora "Compra en el gancho" (frigo_buy_medias):
--   * Crea la compra al proveedor (purchases + un renglón sin producto: el stock de medias vive en el frigorífico, no
--     en Stock), así la deuda aparece en Proveedores como cualquier compra. Puede llevar impuestos (tax_amount, 270).
--   * Crea un "DT" de origen 'compra' (frigo_dts.origin_kind), con el proveedor, el precio por kilo al gancho y el
--     flete: así la compra aparece en "Tropas y ganancia" con su costo y lo que se fue vendiendo.
--   * Cada media entra con sus kilos y su cámara. El número (garrón) lo pone la base, correlativo del día igual que la
--     faena (comparten la numeración, así la etiqueta no se repite). Si el proveedor la trae con tropa y garrón, se
--     guardan (tropa en frigo_medias.tropa, garrón del proveedor en frigo_medias.ext_garron); si no, tropa 0.
--   * Después salen por Salidas como siempre (eligiendo cuáles).
-- frigo_void_compra anula la compra entera si todavía no salió ninguna media. Desde Compras no se puede anular ni
-- cambiar sus renglones (se desarmaría el stock de medias): solo agregarle impuestos.
-- frigo_create_salida (248) se reemplaza solo para que el renglón de la cuenta corriente diga "compra" en vez de
-- "tropa 0 · faena".

-- 1) Columnas nuevas ------------------------------------------------------------------------------------------------

alter table public.frigo_dts
  add column if not exists origin_kind text not null default 'faena',
  add column if not exists supplier_id uuid references public.suppliers(id),
  add column if not exists purchase_id uuid references public.purchases(id);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'frigo_dts_origin_kind_check') then
    alter table public.frigo_dts add constraint frigo_dts_origin_kind_check check (origin_kind in ('faena', 'compra'));
  end if;
end
$$;
create index if not exists frigo_dts_purchase_idx on public.frigo_dts (purchase_id) where purchase_id is not null;

alter table public.frigo_medias add column if not exists ext_garron text;

-- La tropa de una media comprada puede no saberse (0).
alter table public.frigo_medias drop constraint if exists frigo_medias_tropa_check;
alter table public.frigo_medias add constraint frigo_medias_tropa_check check (tropa >= 0);

-- 2) Compra en el gancho ----------------------------------------------------------------------------------------------
-- p_medias: [{kg, camara_id, tropa?, garron?}, ...] en el orden en que se cargaron.

create or replace function public.frigo_buy_medias(
  p_branch_id uuid,
  p_supplier_id uuid,
  p_purchase_date date,
  p_invoice_number text,
  p_category text,
  p_price_per_kg numeric,
  p_tax_amount numeric,
  p_freight numeric,
  p_medias jsonb,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_date date := coalesce(p_purchase_date, current_date);
  v_supplier public.suppliers%rowtype;
  v_price numeric(14,2) := round(coalesce(p_price_per_kg, 0), 2);
  v_tax numeric(14,2) := round(coalesce(p_tax_amount, 0), 2);
  v_freight numeric(14,2) := round(coalesce(p_freight, 0), 2);
  v_invoice text := nullif(trim(coalesce(p_invoice_number, '')), '');
  v_category text := coalesce(nullif(trim(coalesce(p_category, '')), ''), 'Media res');
  v_count integer;
  v_next integer;
  v_item jsonb;
  v_i bigint;
  v_kg numeric;
  v_camara uuid;
  v_tropa integer;
  v_ext text;
  v_total_kg numeric := 0;
  v_lines numeric(14,2);
  v_purchase_id uuid := gen_random_uuid();
  v_dt_id uuid := gen_random_uuid();
begin
  select * into c from public.frigo_caller();
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = c.company_id and active = true) then
    raise exception 'Sucursal inválida';
  end if;
  select * into v_supplier from public.suppliers where id = p_supplier_id and company_id = c.company_id;
  if not found or not v_supplier.active then raise exception 'Elegí el proveedor'; end if;
  if v_price <= 0 then raise exception 'Poné el precio por kilo'; end if;
  if v_tax < 0 or v_freight < 0 then raise exception 'Los impuestos y el flete no pueden ser negativos'; end if;
  if p_medias is null or jsonb_typeof(p_medias) <> 'array' then raise exception 'Cargá las medias'; end if;
  v_count := jsonb_array_length(p_medias);
  if v_count = 0 then raise exception 'Cargá al menos una media'; end if;
  if v_count > 1000 then raise exception 'Son demasiadas medias para una sola compra'; end if;

  -- Número de cada media: el mismo correlativo del día que usa la faena (mismo candado).
  perform pg_advisory_xact_lock(hashtext('frigo_garron:' || c.company_id::text || v_date::text));
  select coalesce(max(garron), 0) + 1 into v_next
  from public.frigo_medias where company_id = c.company_id and slaughter_date = v_date;

  -- El DT de la compra primero (las medias lo referencian); kilos y totales se completan abajo.
  insert into public.frigo_dts (id, company_id, branch_id, dt_number, dt_date, producer, category, heads, slaughter_date, status,
                                notes, created_by, origin_kind, supplier_id, price_basis, price, freight)
  values (v_dt_id, c.company_id, p_branch_id, coalesce(v_invoice, 'Compra ' || to_char(v_date, 'DD/MM/YYYY')), v_date,
          v_supplier.name, v_category, greatest(1, ceil(v_count / 2.0)::integer), v_date, 'faenado',
          nullif(trim(coalesce(p_notes, '')), ''), c.user_id, 'compra', v_supplier.id, 'gancho', v_price, v_freight);

  for v_item, v_i in select e, ord from jsonb_array_elements(p_medias) with ordinality as t(e, ord)
  loop
    v_kg := round((v_item->>'kg')::numeric, 1);
    if v_kg is null or v_kg <= 0 or v_kg > 500 then
      raise exception 'Los kilos de la media % no son válidos', v_i;
    end if;
    v_camara := (v_item->>'camara_id')::uuid;
    if not exists (select 1 from public.frigo_camaras where id = v_camara and company_id = c.company_id and active = true) then
      raise exception 'Cámara inválida en la media %', v_i;
    end if;
    v_tropa := coalesce(nullif(trim(coalesce(v_item->>'tropa', '')), '')::integer, 0);
    if v_tropa < 0 then raise exception 'La tropa de la media % no es válida', v_i; end if;
    v_ext := nullif(trim(coalesce(v_item->>'garron', '')), '');
    insert into public.frigo_medias (company_id, branch_id, dt_id, tropa, garron, slaughter_date, animal, side, kg, camara_id, ext_garron)
    values (c.company_id, p_branch_id, v_dt_id, v_tropa, v_next + v_i::integer - 1, v_date,
            ((v_i + 1) / 2)::integer, case when v_i % 2 = 1 then 1 else 2 end, v_kg, v_camara, left(v_ext, 20));
    v_total_kg := v_total_kg + v_kg;
  end loop;

  v_lines := round(v_total_kg * v_price, 2);
  insert into public.purchases (id, company_id, branch_id, supplier_id, purchase_date, invoice_number, total, tax_amount, created_by)
  values (v_purchase_id, c.company_id, p_branch_id, v_supplier.id, v_date, v_invoice, v_lines + v_tax, v_tax, c.user_id);
  insert into public.purchase_items (purchase_id, product_id, description, quantity, unit, unit_price, line_total)
  values (v_purchase_id, null,
          'Medias reses en el gancho · ' || v_count || ' medias (Frigorífico)',
          v_total_kg, 'kg', v_price, v_lines);
  update public.frigo_dts set purchase_id = v_purchase_id where id = v_dt_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, p_branch_id, c.user_id, 'frigo.compra.create', 'frigo_dt', v_dt_id::text,
          jsonb_build_object('purchase_id', v_purchase_id, 'supplier_id', v_supplier.id, 'medias', v_count, 'total_kg', v_total_kg,
                             'price_per_kg', v_price, 'tax', v_tax, 'freight', v_freight,
                             'first_number', v_next, 'last_number', v_next + v_count - 1));

  return jsonb_build_object('dt_id', v_dt_id, 'purchase_id', v_purchase_id, 'medias', v_count, 'total_kg', v_total_kg,
                            'total', v_lines + v_tax, 'first_number', v_next, 'last_number', v_next + v_count - 1);
end;
$$;

-- 3) Anular una compra en el gancho (solo si no salió ninguna media) ----------------------------------------------------

create or replace function public.frigo_void_compra(p_dt_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_dt public.frigo_dts%rowtype;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_medias jsonb;
begin
  select * into c from public.frigo_caller();
  if v_reason is null then raise exception 'Poné por qué se anula'; end if;
  select * into v_dt from public.frigo_dts where id = p_dt_id and company_id = c.company_id for update;
  if not found or v_dt.origin_kind <> 'compra' then raise exception 'Compra inválida'; end if;
  if exists (select 1 from public.frigo_medias where dt_id = v_dt.id and salida_id is not null) then
    raise exception 'Ya salieron medias de esta compra: anulá primero esas salidas';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('garron', garron, 'kg', kg, 'tropa', tropa) order by garron), '[]'::jsonb)
  into v_medias from public.frigo_medias where dt_id = v_dt.id;

  if v_dt.purchase_id is not null then
    -- Deja que el control de Compras (abajo) acepte la anulación que viene de acá.
    perform set_config('patagonia.frigo_void_compra', v_dt.purchase_id::text, true);
    update public.purchases set status = 'voided' where id = v_dt.purchase_id and status = 'active';
    perform set_config('patagonia.frigo_void_compra', '', true);
  end if;
  delete from public.frigo_byproducts where dt_id = v_dt.id and voided_at is not null;
  if exists (select 1 from public.frigo_byproducts where dt_id = v_dt.id) then
    raise exception 'La compra tiene subproductos cargados: anulalos primero';
  end if;
  delete from public.frigo_medias where dt_id = v_dt.id;
  delete from public.frigo_dts where id = v_dt.id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, v_dt.branch_id, c.user_id, 'frigo.compra.void', 'frigo_dt', v_dt.id::text,
          to_jsonb(v_dt) || jsonb_build_object('medias', v_medias), jsonb_build_object('reason', v_reason));
end;
$$;

-- 4) Desde Compras no se anula ni se cambian los renglones de una compra del frigorífico -------------------------------
-- (los impuestos sí: set_purchase_taxes solo cambia tax_amount y total).

create or replace function public.purchases_frigo_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_purchase_id uuid;
begin
  if tg_table_name = 'purchases' then
    if new.status is not distinct from old.status and new.supplier_id = old.supplier_id then
      return new;
    end if;
    v_purchase_id := old.id;
  else
    v_purchase_id := old.purchase_id;
  end if;
  if exists (select 1 from public.frigo_dts where purchase_id = v_purchase_id)
     and coalesce(current_setting('patagonia.frigo_void_compra', true), '') <> v_purchase_id::text then
    raise exception 'Esta compra es de medias del Frigorífico: anulala desde Frigorífico → Compra en el gancho';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function public.purchases_frigo_guard() from public, anon, authenticated;

drop trigger if exists purchases_frigo_guard on public.purchases;
create trigger purchases_frigo_guard
before update or delete on public.purchases
for each row execute function public.purchases_frigo_guard();

drop trigger if exists purchase_items_frigo_guard on public.purchase_items;
create trigger purchase_items_frigo_guard
before update or delete on public.purchase_items
for each row execute function public.purchases_frigo_guard();

-- 5) Una compra no es faena a terceros -------------------------------------------------------------------------------

create or replace function public.frigo_set_dt_owner(
  p_dt_id uuid,
  p_owner_customer_id uuid,
  p_service_basis text,
  p_service_price numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_dt public.frigo_dts%rowtype;
begin
  select * into c from public.frigo_caller();
  select * into v_dt from public.frigo_dts where id = p_dt_id and company_id = c.company_id for update;
  if not found then raise exception 'DT inválido'; end if;
  if v_dt.origin_kind = 'compra' and p_owner_customer_id is not null then
    raise exception 'Es una compra en el gancho: no puede ser faena a terceros';
  end if;
  if v_dt.service_charge_id is not null then raise exception 'El servicio de faena ya se cobró: anulá el cobro antes de cambiarlo'; end if;
  if exists (select 1 from public.frigo_medias where dt_id = v_dt.id and salida_id is not null) then
    raise exception 'Ya salieron medias de este DT: no se puede cambiar de quién es la hacienda';
  end if;

  if p_owner_customer_id is null then
    update public.frigo_dts set owner_customer_id = null, service_basis = null, service_price = null where id = v_dt.id;
  else
    if not exists (select 1 from public.customers where id = p_owner_customer_id and company_id = c.company_id and active = true) then
      raise exception 'Cliente inválido';
    end if;
    if p_service_basis not in ('cabeza', 'kg') then raise exception 'Elegí si el servicio se cobra por cabeza o por kilo'; end if;
    if p_service_price is null or p_service_price < 0 then raise exception 'Poné el precio del servicio de faena'; end if;
    update public.frigo_dts
    set owner_customer_id = p_owner_customer_id, service_basis = p_service_basis, service_price = round(p_service_price, 2),
        live_kg = null, price_basis = null, price = null, commission_pct = 0, freight = 0, other_costs = 0
    where id = v_dt.id;
  end if;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_dt.branch_id, c.user_id, 'frigo.dt.owner', 'frigo_dt', v_dt.id::text,
          jsonb_build_object('owner_customer_id', p_owner_customer_id, 'service_basis', p_service_basis, 'service_price', p_service_price));
end;
$$;

-- 6) Salida: igual que la 248; el renglón de una media comprada dice "compra" -----------------------------------------

create or replace function public.frigo_media_description(p_media_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when d.origin_kind = 'compra' then
      'Media res n° ' || m.garron || ' · compra ' || to_char(m.slaughter_date, 'DD/MM')
        || case when m.tropa > 0 then ' · tropa ' || m.tropa else '' end
        || case when m.ext_garron is not null then ' · garrón ' || m.ext_garron else '' end
    else
      'Media res · tropa ' || m.tropa || ' · garrón ' || m.garron || ' · faena ' || to_char(m.slaughter_date, 'DD/MM')
  end
  from public.frigo_medias m join public.frigo_dts d on d.id = m.dt_id
  where m.id = p_media_id;
$$;
revoke all on function public.frigo_media_description(uuid) from public, anon, authenticated;

create or replace function public.frigo_create_salida(
  p_branch_id uuid,
  p_salida_date date,
  p_kind text,
  p_customer_id uuid,
  p_dest_branch_id uuid,
  p_product_id uuid,
  p_price_per_kg numeric,
  p_media_ids uuid[],
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_date date := coalesce(p_salida_date, current_date);
  v_salida_id uuid := gen_random_uuid();
  v_charge_id uuid;
  v_number integer;
  v_count integer;
  v_kg numeric := 0;
  v_total numeric := 0;
  v_price numeric(14,2);
  v_m record;
  v_ids uuid[];
  v_owners uuid[];
  v_has_own boolean;
  v_third boolean;
begin
  select * into c from public.frigo_caller();
  if p_kind not in ('cliente', 'sucursal') then raise exception 'Tipo de salida inválido'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = c.company_id and active = true) then
    raise exception 'Sucursal inválida';
  end if;
  select array_agg(distinct x) into v_ids from unnest(p_media_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then raise exception 'Elegí al menos una media'; end if;

  -- Bloquea las medias y verifica que sigan en cámara.
  v_count := 0;
  for v_m in
    select id, tropa, garron, kg, salida_id from public.frigo_medias
    where company_id = c.company_id and id = any(v_ids)
    order by slaughter_date, garron
    for update
  loop
    if v_m.salida_id is not null then
      raise exception 'La media n° % (tropa %) ya salió', v_m.garron, v_m.tropa;
    end if;
    v_count := v_count + 1;
    v_kg := v_kg + v_m.kg;
  end loop;
  if v_count <> cardinality(v_ids) then raise exception 'Alguna media no existe'; end if;

  -- De quién es la hacienda (248).
  select array_agg(distinct d.owner_customer_id) filter (where d.owner_customer_id is not null),
         bool_or(d.owner_customer_id is null)
  into v_owners, v_has_own
  from public.frigo_medias m join public.frigo_dts d on d.id = m.dt_id
  where m.id = any(v_ids);
  v_third := coalesce(cardinality(v_owners), 0) > 0;
  if v_third and (v_has_own or cardinality(v_owners) > 1) then
    raise exception 'No mezcles en un remito medias propias con medias de terceros (ni de dos dueños distintos)';
  end if;
  if v_third and (p_kind <> 'cliente' or p_customer_id is distinct from v_owners[1]) then
    raise exception 'Esas medias son de un cliente (faena a terceros): solo pueden salir hacia su dueño';
  end if;

  if p_kind = 'cliente' then
    if not exists (select 1 from public.customers where id = p_customer_id and company_id = c.company_id and active = true) then
      raise exception 'Cliente inválido';
    end if;
    v_price := round(coalesce(p_price_per_kg, 0), 2);
    if v_price < 0 or (v_price = 0 and not v_third) then raise exception 'Poné el precio por kilo'; end if;
    if v_price > 0 then
      select round(sum(round(kg * v_price, 2))) into v_total from public.frigo_medias where id = any(v_ids);
    end if;
  else
    if not exists (select 1 from public.branches where id = p_dest_branch_id and company_id = c.company_id and active = true) then
      raise exception 'Carnicería (sucursal) inválida';
    end if;
    if not exists (select 1 from public.products where id = p_product_id and company_id = c.company_id and active = true) then
      raise exception 'Producto inválido';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('frigo_salida:' || c.company_id::text));
  select coalesce(max(number), 0) + 1 into v_number from public.frigo_salidas where company_id = c.company_id;

  if p_kind = 'cliente' and v_total > 0 then
    v_charge_id := gen_random_uuid();
    insert into public.customer_charges (id, company_id, customer_id, charge_date, amount, reason, created_by)
    values (v_charge_id, c.company_id, p_customer_id, v_date, v_total,
            'Frigorífico · remito ' || v_number || ' · ' || v_count || ' medias · ' || replace(to_char(v_kg, 'FM9999990.0'), '.', ',') || ' kg',
            c.user_id);
    insert into public.customer_charge_items (charge_id, product_id, description, quantity, unit_price, line_total)
    select v_charge_id, null, public.frigo_media_description(id), kg, v_price, round(kg * v_price, 2)
    from public.frigo_medias where id = any(v_ids)
    order by slaughter_date, garron;
  end if;

  insert into public.frigo_salidas (id, company_id, branch_id, number, salida_date, kind, customer_id, dest_branch_id, product_id,
                                    price_per_kg, total_kg, total, customer_charge_id, notes, created_by)
  values (v_salida_id, c.company_id, p_branch_id, v_number, v_date, p_kind,
          case when p_kind = 'cliente' then p_customer_id end,
          case when p_kind = 'sucursal' then p_dest_branch_id end,
          case when p_kind = 'sucursal' then p_product_id end,
          case when p_kind = 'cliente' then v_price end,
          v_kg, v_total, v_charge_id, nullif(trim(coalesce(p_notes, '')), ''), c.user_id);

  if p_kind = 'sucursal' then
    insert into public.inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reference_type, reference_id, reason, created_by)
    values (c.company_id, p_dest_branch_id, p_product_id, 'frigo_ingreso', v_kg, 'frigo_salida', v_salida_id,
            'Ingreso desde Frigorífico · remito ' || v_number || ' · ' || v_count || ' medias', c.user_id);
  end if;

  update public.frigo_medias set salida_id = v_salida_id where id = any(v_ids);

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, p_branch_id, c.user_id, 'frigo.salida.create', 'frigo_salida', v_salida_id::text,
          jsonb_build_object('number', v_number, 'kind', p_kind, 'customer_id', p_customer_id, 'dest_branch_id', p_dest_branch_id,
                             'medias', v_count, 'total_kg', v_kg, 'price_per_kg', v_price, 'total', v_total, 'terceros', v_third));

  return jsonb_build_object('id', v_salida_id, 'number', v_number, 'medias', v_count, 'total_kg', v_kg, 'total', v_total);
end;
$$;

-- 7) Permisos -------------------------------------------------------------------------------------------------------

revoke all on function public.frigo_buy_medias(uuid, uuid, date, text, text, numeric, numeric, numeric, jsonb, text) from public, anon;
grant execute on function public.frigo_buy_medias(uuid, uuid, date, text, text, numeric, numeric, numeric, jsonb, text) to authenticated;
revoke all on function public.frigo_void_compra(uuid, text) from public, anon;
grant execute on function public.frigo_void_compra(uuid, text) to authenticated;
revoke all on function public.frigo_set_dt_owner(uuid, uuid, text, numeric) from public, anon;
grant execute on function public.frigo_set_dt_owner(uuid, uuid, text, numeric) to authenticated;
revoke all on function public.frigo_create_salida(uuid, date, text, uuid, uuid, uuid, numeric, uuid[], text) from public, anon;
grant execute on function public.frigo_create_salida(uuid, date, text, uuid, uuid, uuid, numeric, uuid[], text) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('295_frigo_compra_gancho') on conflict do nothing;
