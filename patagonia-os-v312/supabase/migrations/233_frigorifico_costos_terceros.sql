-- 233: Frigorífico, etapa 2 (pedido del dueño 29/11/2026, junto con el Sistema Frigorífico de la 232).
--
--   1) Costo de la hacienda en cada DT: kilos vivos, precio (por kilo vivo, por kilo al gancho o por cabeza),
--      comisión, flete y otros gastos. Con eso la web calcula el rendimiento (gancho / vivo), el costo por kilo y la
--      ganancia de cada tropa (frigo-logic.ts, tropaEconomics). Se puede cargar o corregir en cualquier momento.
--   2) Faena a terceros: el DT puede ser de hacienda de un cliente (owner_customer_id). No tiene costo de compra: se le
--      cobra el servicio de faena (por cabeza o por kilo al gancho) a su cuenta corriente, y sus medias solo pueden
--      salir hacia él (sin precio, o con precio si además se le vende algo: entonces no son "de terceros").
--   3) Subproductos de cada tropa (menudencias, cuero, grasa, cabeza, patas, otro): cantidad y lo que se cobró; si se
--      elige un cliente, va a su cuenta corriente como una entrega más.
--
-- Todo pasa por funciones (frigo_caller de la 169: dueño, administrador o encargado de una empresa con 'frigorifico').
-- Lo de la 169 que ya funciona no cambia, salvo frigo_create_salida (acepta la entrega al dueño de la hacienda) y el
-- control de customer_charges (tampoco deja borrar desde Clientes el servicio ni los subproductos).

-- 1) Columnas nuevas del DT -----------------------------------------------------------------------------------------

alter table public.frigo_dts
  add column if not exists owner_customer_id uuid references public.customers(id),
  add column if not exists live_kg numeric(12,1) check (live_kg is null or live_kg > 0),
  add column if not exists price_basis text check (price_basis is null or price_basis in ('vivo', 'gancho', 'cabeza')),
  add column if not exists price numeric(14,2) check (price is null or price >= 0),
  add column if not exists commission_pct numeric(5,2) not null default 0 check (commission_pct between 0 and 100),
  add column if not exists freight numeric(14,2) not null default 0 check (freight >= 0),
  add column if not exists other_costs numeric(14,2) not null default 0 check (other_costs >= 0),
  add column if not exists service_basis text check (service_basis is null or service_basis in ('cabeza', 'kg')),
  add column if not exists service_price numeric(14,2) check (service_price is null or service_price >= 0),
  add column if not exists service_charge_id uuid references public.customer_charges(id);

-- 2) Subproductos ---------------------------------------------------------------------------------------------------

create table if not exists public.frigo_byproducts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  dt_id uuid not null references public.frigo_dts(id),
  kind text not null check (kind in ('menudencias', 'cuero', 'grasa', 'cabeza', 'patas', 'otro')),
  description text,
  quantity numeric(12,1) not null check (quantity > 0),
  unit text not null check (unit in ('kg', 'u')),
  amount numeric(14,2) not null default 0 check (amount >= 0),
  customer_id uuid references public.customers(id),
  customer_charge_id uuid references public.customer_charges(id),
  sale_date date not null,
  notes text,
  voided_at timestamptz,
  voided_reason text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists frigo_byproducts_dt_idx on public.frigo_byproducts (company_id, dt_id);

alter table public.frigo_byproducts enable row level security;
revoke all on public.frigo_byproducts from anon, authenticated;
grant select on public.frigo_byproducts to authenticated;
drop policy if exists frigo_byproducts_company_read on public.frigo_byproducts;
create policy frigo_byproducts_company_read on public.frigo_byproducts for select to authenticated using (company_id = public.current_company_id());
drop policy if exists frigo_feature on public.frigo_byproducts;
create policy frigo_feature on public.frigo_byproducts as restrictive for all to authenticated using (public.frigo_enabled()) with check (public.frigo_enabled());
drop trigger if exists zz_accountant_readonly on public.frigo_byproducts;
create trigger zz_accountant_readonly before insert or update or delete on public.frigo_byproducts for each statement execute function public.accountant_readonly_guard();

-- 3) Costo de la hacienda -------------------------------------------------------------------------------------------

create or replace function public.frigo_save_dt_costs(
  p_dt_id uuid,
  p_live_kg numeric,
  p_price_basis text,
  p_price numeric,
  p_commission_pct numeric,
  p_freight numeric,
  p_other_costs numeric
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
  if v_dt.owner_customer_id is not null then raise exception 'Es hacienda de un cliente (faena a terceros): no tiene costo de compra'; end if;
  if p_live_kg is not null and (p_live_kg <= 0 or p_live_kg > 2000000) then raise exception 'Los kilos vivos no son válidos'; end if;
  if p_price_basis is not null and p_price_basis not in ('vivo', 'gancho', 'cabeza') then raise exception 'Elegí cómo se paga la hacienda'; end if;
  if p_price is not null and p_price < 0 then raise exception 'El precio no puede ser negativo'; end if;
  if (p_price is null) <> (p_price_basis is null) then raise exception 'Poné el precio y cómo se paga (kilo vivo, kilo al gancho o cabeza)'; end if;
  if p_price_basis = 'vivo' and p_live_kg is null then raise exception 'Para pagar por kilo vivo, poné los kilos vivos'; end if;
  if coalesce(p_commission_pct, 0) < 0 or coalesce(p_commission_pct, 0) > 100 then raise exception 'La comisión va de 0 a 100 %%'; end if;
  if coalesce(p_freight, 0) < 0 or coalesce(p_other_costs, 0) < 0 then raise exception 'El flete y los otros gastos no pueden ser negativos'; end if;

  update public.frigo_dts
  set live_kg = round(p_live_kg, 1), price_basis = p_price_basis, price = round(p_price, 2),
      commission_pct = round(coalesce(p_commission_pct, 0), 2), freight = round(coalesce(p_freight, 0), 2),
      other_costs = round(coalesce(p_other_costs, 0), 2)
  where id = v_dt.id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, v_dt.branch_id, c.user_id, 'frigo.dt.costs', 'frigo_dt', v_dt.id::text,
          jsonb_build_object('live_kg', v_dt.live_kg, 'price_basis', v_dt.price_basis, 'price', v_dt.price,
                             'commission_pct', v_dt.commission_pct, 'freight', v_dt.freight, 'other_costs', v_dt.other_costs),
          jsonb_build_object('live_kg', p_live_kg, 'price_basis', p_price_basis, 'price', p_price,
                             'commission_pct', p_commission_pct, 'freight', p_freight, 'other_costs', p_other_costs));
end;
$$;

-- 4) Faena a terceros: de quién es la hacienda y cuánto se cobra el servicio ----------------------------------------
-- p_owner_customer_id null = hacienda propia (vuelve a tener costo de compra).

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

-- Cobrar el servicio de faena a la cuenta corriente del dueño (una vez faenado).
create or replace function public.frigo_charge_service(p_dt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_dt public.frigo_dts%rowtype;
  v_kg numeric;
  v_qty numeric;
  v_amount numeric(14,2);
  v_charge_id uuid := gen_random_uuid();
begin
  select * into c from public.frigo_caller();
  select * into v_dt from public.frigo_dts where id = p_dt_id and company_id = c.company_id for update;
  if not found then raise exception 'DT inválido'; end if;
  if v_dt.owner_customer_id is null then raise exception 'Es hacienda propia: no hay servicio de faena para cobrar'; end if;
  if v_dt.status <> 'faenado' then raise exception 'Primero hay que faenar el DT'; end if;
  if v_dt.service_charge_id is not null then raise exception 'El servicio de faena ya se cobró'; end if;

  select coalesce(sum(kg), 0) into v_kg from public.frigo_medias where dt_id = v_dt.id;
  v_qty := case when v_dt.service_basis = 'kg' then v_kg else v_dt.heads end;
  v_amount := round(v_qty * coalesce(v_dt.service_price, 0));
  if v_amount <= 0 then raise exception 'El servicio da $ 0: revisá el precio'; end if;

  insert into public.customer_charges (id, company_id, customer_id, charge_date, amount, reason, created_by)
  values (v_charge_id, c.company_id, v_dt.owner_customer_id, coalesce(v_dt.slaughter_date, current_date), v_amount,
          'Frigorífico · servicio de faena · tropa ' || v_dt.tropa || ' · ' || v_dt.heads || ' cabezas', c.user_id);
  insert into public.customer_charge_items (charge_id, product_id, description, quantity, unit_price, line_total)
  values (v_charge_id, null,
          'Servicio de faena · tropa ' || v_dt.tropa || case when v_dt.service_basis = 'kg' then ' · por kilo al gancho' else ' · por cabeza' end,
          v_qty, v_dt.service_price, v_amount);
  update public.frigo_dts set service_charge_id = v_charge_id where id = v_dt.id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_dt.branch_id, c.user_id, 'frigo.dt.service_charge', 'frigo_dt', v_dt.id::text,
          jsonb_build_object('charge_id', v_charge_id, 'amount', v_amount, 'quantity', v_qty));
  return jsonb_build_object('charge_id', v_charge_id, 'amount', v_amount);
end;
$$;

create or replace function public.frigo_void_service(p_dt_id uuid)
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
  if v_dt.service_charge_id is null then raise exception 'El servicio no está cobrado'; end if;
  update public.frigo_dts set service_charge_id = null where id = v_dt.id;
  -- Si tiene factura, el control de Facturas frena el borrado.
  delete from public.customer_charges where id = v_dt.service_charge_id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data)
  values (c.company_id, v_dt.branch_id, c.user_id, 'frigo.dt.service_void', 'frigo_dt', v_dt.id::text,
          jsonb_build_object('charge_id', v_dt.service_charge_id));
end;
$$;

-- 5) Subproductos ---------------------------------------------------------------------------------------------------

create or replace function public.frigo_add_byproduct(
  p_dt_id uuid,
  p_kind text,
  p_description text,
  p_quantity numeric,
  p_unit text,
  p_amount numeric,
  p_customer_id uuid,
  p_sale_date date,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_dt public.frigo_dts%rowtype;
  v_id uuid := gen_random_uuid();
  v_charge_id uuid;
  v_amount numeric(14,2) := round(coalesce(p_amount, 0));
  v_date date := coalesce(p_sale_date, current_date);
  v_label text;
begin
  select * into c from public.frigo_caller();
  select * into v_dt from public.frigo_dts where id = p_dt_id and company_id = c.company_id;
  if not found then raise exception 'DT inválido'; end if;
  if v_dt.status <> 'faenado' then raise exception 'Los subproductos se cargan después de la faena'; end if;
  if p_kind not in ('menudencias', 'cuero', 'grasa', 'cabeza', 'patas', 'otro') then raise exception 'Tipo de subproducto inválido'; end if;
  if p_kind = 'otro' and nullif(trim(coalesce(p_description, '')), '') is null then raise exception 'Escribí qué subproducto es'; end if;
  if p_quantity is null or round(p_quantity, 1) <= 0 then raise exception 'Poné la cantidad'; end if;
  if p_unit not in ('kg', 'u') then raise exception 'Unidad inválida'; end if;
  if v_amount < 0 then raise exception 'El importe no puede ser negativo'; end if;

  v_label := coalesce(nullif(trim(coalesce(p_description, '')), ''), initcap(p_kind));
  if p_customer_id is not null then
    if not exists (select 1 from public.customers where id = p_customer_id and company_id = c.company_id and active = true) then
      raise exception 'Cliente inválido';
    end if;
    if v_amount <= 0 then raise exception 'Para mandarlo a la cuenta corriente, poné el importe'; end if;
    v_charge_id := gen_random_uuid();
    insert into public.customer_charges (id, company_id, customer_id, charge_date, amount, reason, created_by)
    values (v_charge_id, c.company_id, p_customer_id, v_date, v_amount,
            'Frigorífico · ' || v_label || ' · tropa ' || v_dt.tropa, c.user_id);
    insert into public.customer_charge_items (charge_id, product_id, description, quantity, unit_price, line_total)
    values (v_charge_id, null, v_label || ' · tropa ' || v_dt.tropa || ' (' || case when p_unit = 'kg' then 'kg' else 'unidades' end || ')',
            round(p_quantity, 1), round(v_amount / round(p_quantity, 1), 2), v_amount);
  end if;

  insert into public.frigo_byproducts (id, company_id, dt_id, kind, description, quantity, unit, amount, customer_id, customer_charge_id,
                                       sale_date, notes, created_by)
  values (v_id, c.company_id, v_dt.id, p_kind, nullif(trim(coalesce(p_description, '')), ''), round(p_quantity, 1), p_unit, v_amount,
          p_customer_id, v_charge_id, v_date, nullif(trim(coalesce(p_notes, '')), ''), c.user_id);

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_dt.branch_id, c.user_id, 'frigo.byproduct.add', 'frigo_byproduct', v_id::text,
          jsonb_build_object('dt_id', v_dt.id, 'kind', p_kind, 'quantity', p_quantity, 'unit', p_unit, 'amount', v_amount, 'customer_id', p_customer_id));
  return v_id;
end;
$$;

create or replace function public.frigo_void_byproduct(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_b public.frigo_byproducts%rowtype;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  select * into c from public.frigo_caller();
  if v_reason is null then raise exception 'Poné por qué se anula'; end if;
  select * into v_b from public.frigo_byproducts where id = p_id and company_id = c.company_id for update;
  if not found then raise exception 'Subproducto inválido'; end if;
  if v_b.voided_at is not null then raise exception 'Ya está anulado'; end if;
  update public.frigo_byproducts set voided_at = now(), voided_reason = v_reason, customer_charge_id = null where id = v_b.id;
  if v_b.customer_charge_id is not null then
    delete from public.customer_charges where id = v_b.customer_charge_id;
  end if;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, c.user_id, 'frigo.byproduct.void', 'frigo_byproduct', v_b.id::text, to_jsonb(v_b), jsonb_build_object('reason', v_reason));
end;
$$;

-- 6) Salida: igual que la 169, más la entrega al dueño de la hacienda (faena a terceros) ----------------------------
-- Las medias de un DT de terceros solo salen hacia su dueño y no se mezclan con medias propias en el mismo remito.
-- Precio 0 (o vacío) = se entrega sin cobrar la carne (el servicio se cobra aparte); la salida queda sin entrega en
-- la cuenta corriente.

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
      raise exception 'La media tropa % garrón % ya salió', v_m.tropa, v_m.garron;
    end if;
    v_count := v_count + 1;
    v_kg := v_kg + v_m.kg;
  end loop;
  if v_count <> cardinality(v_ids) then raise exception 'Alguna media no existe'; end if;

  -- De quién es la hacienda (233).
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
    select v_charge_id, null,
           'Media res · tropa ' || tropa || ' · garrón ' || garron || ' · faena ' || to_char(slaughter_date, 'DD/MM'),
           kg, v_price, round(kg * v_price, 2)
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

-- 7) Lo que el frigorífico manda a una cuenta corriente se anula desde el frigorífico --------------------------------

create or replace function public.customer_charges_frigo_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.amount = old.amount and new.customer_id = old.customer_id then
    return new;
  end if;
  if exists (select 1 from public.frigo_salidas where customer_charge_id = old.id and voided_at is null) then
    raise exception 'Esta entrega salió del Frigorífico: anulala desde Frigorífico → Salidas';
  end if;
  if exists (select 1 from public.frigo_dts where service_charge_id = old.id) then
    raise exception 'Es el servicio de faena del Frigorífico: anulalo desde Frigorífico → Tropas';
  end if;
  if exists (select 1 from public.frigo_byproducts where customer_charge_id = old.id and voided_at is null) then
    raise exception 'Es un subproducto del Frigorífico: anulalo desde Frigorífico → Tropas';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function public.customer_charges_frigo_guard() from public, anon, authenticated;

-- 8) Permisos -------------------------------------------------------------------------------------------------------

revoke all on function public.frigo_save_dt_costs(uuid, numeric, text, numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.frigo_save_dt_costs(uuid, numeric, text, numeric, numeric, numeric, numeric) to authenticated;
revoke all on function public.frigo_set_dt_owner(uuid, uuid, text, numeric) from public, anon;
grant execute on function public.frigo_set_dt_owner(uuid, uuid, text, numeric) to authenticated;
revoke all on function public.frigo_charge_service(uuid) from public, anon;
grant execute on function public.frigo_charge_service(uuid) to authenticated;
revoke all on function public.frigo_void_service(uuid) from public, anon;
grant execute on function public.frigo_void_service(uuid) to authenticated;
revoke all on function public.frigo_add_byproduct(uuid, text, text, numeric, text, numeric, uuid, date, text) from public, anon;
grant execute on function public.frigo_add_byproduct(uuid, text, text, numeric, text, numeric, uuid, date, text) to authenticated;
revoke all on function public.frigo_void_byproduct(uuid, text) from public, anon;
grant execute on function public.frigo_void_byproduct(uuid, text) to authenticated;
revoke all on function public.frigo_create_salida(uuid, date, text, uuid, uuid, uuid, numeric, uuid[], text) from public, anon;
grant execute on function public.frigo_create_salida(uuid, date, text, uuid, uuid, uuid, numeric, uuid[], text) to authenticated;

insert into public.schema_migrations (version) values ('233_frigorifico_costos_terceros') on conflict do nothing;
