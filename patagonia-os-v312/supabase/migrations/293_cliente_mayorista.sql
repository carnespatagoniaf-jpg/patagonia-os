-- 293: Cliente mayorista (2026-12-09, pedido de un cliente que vende a cuenta corriente a otros comercios).
--
-- 1) CUIT y condición de IVA en la ficha del cliente. Antes customers.tax_id / tax_condition se llenaban solos
--    recién con la primera factura (136). Ahora se cargan de antemano con set_customer_tax_data y la factura
--    A o B sale sola desde la primera venta.
--
-- 2) Percepción de Ingresos Brutos en las facturas de Clientes (cuenta corriente).
--    - company_fiscal_settings: iibb_perception_enabled (el negocio es agente de percepción), jurisdicción,
--      alícuota general y base mínima (neto sin IVA desde el que se percibe). Se guarda con
--      set_iibb_perception_settings (dueño o administrador).
--    - customers.iibb_perception_rate: alícuota de ese cliente (la del padrón). Null = la general; 0 = no se le percibe.
--    - Se percibe solo en Factura A o B a un cliente con CUIT que no es consumidor final, sobre el neto sin IVA.
--      Factura C (el negocio es monotributista) y Mostrador no cambian.
--    - invoices: iibb_perception (importe), iibb_perception_rate, iibb_perception_base, iibb_jurisdiction. El total de
--      la factura pasa a ser venta + percepción; arca-invoice lo manda en el bloque Tributos (Id 7).
--    - Cuenta corriente: la percepción entra como un movimiento aparte ("Percepción IIBB ...", con
--      customer_charges.perception_invoice_id). Así el cliente la debe, pero NO cuenta como venta: los reportes que
--      suman ventas a cuenta (accounting_month, close_profitability_period, period_result_report) pasan a leer la vista
--      customer_charges_sales, que la deja afuera. Si la factura se rechaza o se descarta, o sale la nota de crédito
--      que la anula, el movimiento se borra solo. Mientras la factura está viva no se puede tocar a mano.
--    - La nota de crédito copia la percepción de la factura que anula.
--
-- 3) Quién desposta: carcass_batches.butcher_employee_id (un empleado de Empleados) y carcass_butcher_yields, el
--    rinde de cada carnicero por tipo de animal con las reses pesadas de verdad.
--
-- No cambia ningún dato existente: todo lo nuevo arranca vacío o apagado.

-- ---------------------------------------------------------------------------------------------------------------
-- Columnas
-- ---------------------------------------------------------------------------------------------------------------

alter table public.customers
  add column if not exists iibb_perception_rate numeric(6,3);
alter table public.customers drop constraint if exists customers_iibb_perception_rate_check;
alter table public.customers add constraint customers_iibb_perception_rate_check
  check (iibb_perception_rate is null or (iibb_perception_rate >= 0 and iibb_perception_rate <= 20));
comment on column public.customers.iibb_perception_rate is 'Alícuota de percepción de IIBB de este cliente (%). Null = la general del negocio; 0 = no se le percibe.';

alter table public.company_fiscal_settings
  add column if not exists iibb_perception_enabled boolean not null default false,
  add column if not exists iibb_perception_jurisdiction text,
  add column if not exists iibb_perception_default_rate numeric(6,3) not null default 0,
  add column if not exists iibb_perception_min_base numeric(14,2) not null default 0;
alter table public.company_fiscal_settings drop constraint if exists company_fiscal_settings_iibb_rate_check;
alter table public.company_fiscal_settings add constraint company_fiscal_settings_iibb_rate_check
  check (iibb_perception_default_rate >= 0 and iibb_perception_default_rate <= 20 and iibb_perception_min_base >= 0);

alter table public.invoices
  add column if not exists iibb_perception numeric(14,2) not null default 0,
  add column if not exists iibb_perception_rate numeric(6,3),
  add column if not exists iibb_perception_base numeric(14,2),
  add column if not exists iibb_jurisdiction text;
comment on column public.invoices.iibb_perception is 'Percepción de IIBB incluida en total (tributo Id 7 en ARCA).';

alter table public.customer_charges
  add column if not exists perception_invoice_id uuid references public.invoices(id) on delete cascade;
create index if not exists customer_charges_perception_invoice_idx
  on public.customer_charges (perception_invoice_id) where perception_invoice_id is not null;
comment on column public.customer_charges.perception_invoice_id is 'Movimiento de percepción de IIBB de esa factura: suma a la deuda, no es venta.';

alter table public.carcass_batches
  add column if not exists butcher_employee_id uuid references public.employees(id) on delete set null;
create index if not exists carcass_batches_butcher_idx
  on public.carcass_batches (company_id, butcher_employee_id) where butcher_employee_id is not null;

-- Ventas a cuenta sin los movimientos de percepción (para los reportes de ventas).
create or replace view public.customer_charges_sales with (security_invoker = true) as
  select * from public.customer_charges where perception_invoice_id is null;
grant select on public.customer_charges_sales to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 1) CUIT y condición de IVA en la ficha
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.set_customer_tax_data(
  p_customer_id uuid,
  p_tax_id text,
  p_tax_condition text,
  p_iibb_perception_rate numeric default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_role text;
  v_doc text := regexp_replace(coalesce(p_tax_id, ''), '\D', '', 'g');
  v_condition text := nullif(trim(coalesce(p_tax_condition, '')), '');
  v_old public.customers%rowtype;
begin
  if v_user_id is null then raise exception 'Usuario no autenticado'; end if;
  select company_id, role into v_company_id, v_role from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then
    raise exception 'Solo el dueño, un administrador o el encargado cambia los datos fiscales del cliente';
  end if;

  select * into v_old from public.customers where id = p_customer_id and company_id = v_company_id for update;
  if v_old.id is null then raise exception 'Cliente inválido'; end if;

  if v_condition is not null and v_condition not in ('consumidor_final', 'responsable_inscripto', 'monotributo', 'exento') then
    raise exception 'Condición de IVA inválida';
  end if;
  if v_doc <> '' then
    if length(v_doc) = 11 then
      if not public.is_valid_cuit(v_doc) then raise exception 'El CUIT no es válido: revisá los números'; end if;
    elsif length(v_doc) not between 7 and 8 then
      raise exception 'Poné un CUIT (11 números) o un DNI (7 u 8)';
    end if;
  end if;
  if v_condition in ('responsable_inscripto', 'monotributo') and length(v_doc) <> 11 then
    raise exception 'Para Responsable Inscripto o Monotributo hace falta el CUIT (11 números)';
  end if;
  if p_iibb_perception_rate is not null and (p_iibb_perception_rate < 0 or p_iibb_perception_rate > 20) then
    raise exception 'La alícuota de IIBB tiene que estar entre 0 y 20';
  end if;

  update public.customers
  set tax_id = nullif(v_doc, ''),
      tax_condition = v_condition,
      iibb_perception_rate = p_iibb_perception_rate
  where id = p_customer_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_company_id, v_old.branch_id, v_user_id, 'customer.tax_data', 'customer', p_customer_id::text,
          jsonb_build_object('tax_id', v_old.tax_id, 'tax_condition', v_old.tax_condition, 'iibb_perception_rate', v_old.iibb_perception_rate),
          jsonb_build_object('tax_id', nullif(v_doc, ''), 'tax_condition', v_condition, 'iibb_perception_rate', p_iibb_perception_rate));
end;
$$;
revoke all on function public.set_customer_tax_data(uuid, text, text, numeric) from public, anon;
grant execute on function public.set_customer_tax_data(uuid, text, text, numeric) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 2) Percepción de IIBB
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.set_iibb_perception_settings(
  p_enabled boolean,
  p_jurisdiction text,
  p_default_rate numeric,
  p_min_base numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_role text;
begin
  perform public.require_plan('estandar');
  if v_user_id is null then raise exception 'Usuario no autenticado'; end if;
  select company_id, role into v_company_id, v_role from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then
    raise exception 'Solo el dueño o un administrador cambia la percepción de IIBB';
  end if;
  if not exists (select 1 from public.company_fiscal_settings where company_id = v_company_id) then
    raise exception 'Primero guardá los datos fiscales del negocio';
  end if;
  if coalesce(p_default_rate, 0) < 0 or coalesce(p_default_rate, 0) > 20 then
    raise exception 'La alícuota tiene que estar entre 0 y 20';
  end if;
  if coalesce(p_min_base, 0) < 0 then
    raise exception 'La base mínima no puede ser negativa';
  end if;
  if coalesce(p_enabled, false) and nullif(trim(coalesce(p_jurisdiction, '')), '') is null then
    raise exception 'Elegí la jurisdicción (por ejemplo, Buenos Aires - ARBA)';
  end if;

  update public.company_fiscal_settings
  set iibb_perception_enabled = coalesce(p_enabled, false),
      iibb_perception_jurisdiction = nullif(trim(coalesce(p_jurisdiction, '')), ''),
      iibb_perception_default_rate = coalesce(p_default_rate, 0),
      iibb_perception_min_base = coalesce(p_min_base, 0),
      updated_by = v_user_id,
      updated_at = now()
  where company_id = v_company_id;

  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company_id, v_user_id, 'fiscal.iibb_perception', 'company', v_company_id::text,
          jsonb_build_object('enabled', coalesce(p_enabled, false), 'jurisdiction', p_jurisdiction, 'rate', p_default_rate, 'min_base', p_min_base));
end;
$$;
revoke all on function public.set_iibb_perception_settings(boolean, text, numeric, numeric) from public, anon;
grant execute on function public.set_iibb_perception_settings(boolean, text, numeric, numeric) to authenticated;

-- Cuánto se percibe. Pura, para poder probarla: devuelve {rate, base, amount} o amount 0.
create or replace function public.iibb_perception_for(
  p_settings public.company_fiscal_settings,
  p_customer_rate numeric,
  p_letter text,
  p_doc_type int,
  p_condition text,
  p_net numeric
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_rate numeric := coalesce(p_customer_rate, p_settings.iibb_perception_default_rate, 0);
  v_amount numeric := 0;
begin
  if not coalesce(p_settings.iibb_perception_enabled, false)
     or p_letter not in ('A', 'B')
     or p_doc_type <> 80
     or coalesce(p_condition, 'consumidor_final') = 'consumidor_final'
     or v_rate <= 0
     or coalesce(p_net, 0) <= 0
     or p_net < coalesce(p_settings.iibb_perception_min_base, 0) then
    return jsonb_build_object('rate', 0, 'base', 0, 'amount', 0);
  end if;
  v_amount := round(p_net * v_rate / 100, 2);
  return jsonb_build_object('rate', v_rate, 'base', p_net, 'amount', v_amount);
end;
$$;
revoke all on function public.iibb_perception_for(public.company_fiscal_settings, numeric, text, int, text, numeric) from public, anon, authenticated;

-- Factura de una venta a cuenta: igual que la 154, más la percepción.
create or replace function public.request_charge_invoice(p_charge_id uuid, p_customer_tax_condition text, p_customer_doc text, p_customer_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_settings public.company_fiscal_settings%rowtype;
  v_charge public.customer_charges%rowtype;
  v_customer public.customers%rowtype;
  v_lines jsonb;
  v_f jsonb;
  v_p jsonb;
  v_perception numeric := 0;
  v_total numeric;
  v_id uuid;
begin
  perform public.require_plan('estandar');
  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  select * into v_settings from public.company_fiscal_settings where company_id = v_company_id;
  if v_settings.company_id is null or not v_settings.enabled then
    raise exception 'La factura electrónica no está activada en este negocio';
  end if;

  select * into v_charge from public.customer_charges where id = p_charge_id and company_id = v_company_id for update;
  if v_charge.id is null then
    raise exception 'Venta inválida';
  end if;
  if v_charge.perception_invoice_id is not null then
    raise exception 'Este movimiento es una percepción de IIBB: no se factura aparte';
  end if;
  if exists (select 1 from public.invoices where customer_charge_id = v_charge.id and kind = 'factura' and status <> 'rechazada') then
    raise exception 'Esta venta ya tiene factura';
  end if;
  select * into v_customer from public.customers where id = v_charge.customer_id;

  select jsonb_agg(jsonb_build_object('rate', p.vat_rate, 'amount', i.line_total))
  into v_lines
  from public.customer_charge_items i
  left join public.products p on p.id = i.product_id and p.company_id = v_company_id
  where i.charge_id = v_charge.id;

  v_f := public.invoice_fields_for(v_settings, v_charge.amount, p_customer_tax_condition, p_customer_doc, v_lines);
  v_p := public.iibb_perception_for(v_settings, v_customer.iibb_perception_rate, v_f->>'letter', (v_f->>'doc_type')::int,
                                     v_f->>'condition', (v_f->>'net')::numeric);
  v_perception := coalesce((v_p->>'amount')::numeric, 0);
  v_total := v_charge.amount + v_perception;

  insert into public.invoices (
    company_id, branch_id, customer_charge_id, kind, letter, voucher_type, point_of_sale, status,
    customer_doc_type, customer_doc_number, customer_name, customer_tax_condition,
    total, net, vat, vat_rate, vat_breakdown, created_by,
    iibb_perception, iibb_perception_rate, iibb_perception_base, iibb_jurisdiction
  ) values (
    v_company_id, v_customer.branch_id, v_charge.id, 'factura', v_f->>'letter', (v_f->>'type')::int, v_settings.point_of_sale, 'pendiente',
    (v_f->>'doc_type')::int, v_f->>'doc', coalesce(nullif(trim(p_customer_name), ''), v_customer.name), v_f->>'condition',
    v_total, (v_f->>'net')::numeric, (v_f->>'vat')::numeric, (v_f->>'rate')::numeric, nullif(v_f->'breakdown', 'null'::jsonb), v_user_id,
    v_perception,
    case when v_perception > 0 then (v_p->>'rate')::numeric end,
    case when v_perception > 0 then (v_p->>'base')::numeric end,
    case when v_perception > 0 then v_settings.iibb_perception_jurisdiction end
  )
  returning id into v_id;

  if v_perception > 0 then
    insert into public.customer_charges (company_id, customer_id, charge_date, amount, reason, created_by, perception_invoice_id)
    values (v_company_id, v_charge.customer_id, v_charge.charge_date, v_perception,
            'Percepción IIBB ' || trim(to_char((v_p->>'rate')::numeric, 'FM990D099')) || '% · Factura ' || (v_f->>'letter'),
            v_user_id, v_id);
  end if;

  update public.customers
  set tax_condition = v_f->>'condition',
      tax_id = case when (v_f->>'doc_type')::int = 99 then tax_id else v_f->>'doc' end
  where id = v_charge.customer_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company_id, v_customer.branch_id, v_user_id, 'invoice.request', 'invoice', v_id::text,
          jsonb_build_object('charge_id', v_charge.id, 'letter', v_f->>'letter', 'total', v_total, 'doc_type', v_f->>'doc_type',
                             'iibb_perception', v_perception));

  return jsonb_build_object('invoice_id', v_id, 'letter', v_f->>'letter', 'total', v_total,
                            'net', (v_f->>'net')::numeric, 'vat', (v_f->>'vat')::numeric, 'iibb_perception', v_perception);
end;
$$;
revoke all on function public.request_charge_invoice(uuid, text, text, text) from public, anon;
grant execute on function public.request_charge_invoice(uuid, text, text, text) to authenticated;

-- La nota de crédito copia también la percepción.
create or replace function public.arca_queue_credit_note(p_invoice_id uuid, p_user_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.invoices%rowtype;
  v_id uuid;
begin
  select * into v_inv from public.invoices where id = p_invoice_id for update;
  if v_inv.id is null or v_inv.kind <> 'factura' or v_inv.status <> 'autorizada' then
    return null;
  end if;
  if exists (select 1 from public.invoices where related_invoice_id = v_inv.id and kind = 'nota_credito' and status <> 'rechazada') then
    return null;
  end if;
  insert into public.invoices (
    company_id, branch_id, pos_sale_id, customer_charge_id, kind, letter, voucher_type, point_of_sale, status,
    customer_doc_type, customer_doc_number, customer_name, customer_tax_condition,
    total, net, vat, vat_rate, vat_breakdown, related_invoice_id, created_by,
    iibb_perception, iibb_perception_rate, iibb_perception_base, iibb_jurisdiction
  ) values (
    v_inv.company_id, v_inv.branch_id, v_inv.pos_sale_id, v_inv.customer_charge_id, 'nota_credito', v_inv.letter,
    case v_inv.voucher_type when 1 then 3 when 6 then 8 else 13 end, v_inv.point_of_sale, 'pendiente',
    v_inv.customer_doc_type, v_inv.customer_doc_number, v_inv.customer_name, v_inv.customer_tax_condition,
    v_inv.total, v_inv.net, v_inv.vat, v_inv.vat_rate, v_inv.vat_breakdown, v_inv.id, p_user_id,
    v_inv.iibb_perception, v_inv.iibb_perception_rate, v_inv.iibb_perception_base, v_inv.iibb_jurisdiction
  )
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.arca_queue_credit_note(uuid, uuid) from public, anon, authenticated;

-- Factura rechazada o descartada, o nota de crédito autorizada: se va el movimiento de percepción.
create or replace function public.invoices_drop_perception_charge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    if new.kind = 'factura' and new.status = 'rechazada' then
      delete from public.customer_charges where perception_invoice_id = new.id;
    elsif new.kind = 'nota_credito' and new.status = 'autorizada' and new.related_invoice_id is not null then
      delete from public.customer_charges where perception_invoice_id = new.related_invoice_id;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists invoices_drop_perception_charge on public.invoices;
create trigger invoices_drop_perception_charge
  after update of status on public.invoices
  for each row execute function public.invoices_drop_perception_charge();

-- La guarda de la 136, más: la percepción de una factura viva no se toca a mano.
create or replace function public.customer_charges_invoice_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.invoices f
    where f.customer_charge_id = old.id and f.kind = 'factura' and f.status in ('pendiente', 'autorizada')
      and not exists (
        select 1 from public.invoices nc
        where nc.related_invoice_id = f.id and nc.kind = 'nota_credito' and nc.status = 'autorizada'
      )
  ) then
    raise exception 'Esta venta tiene factura. Para cambiarla o borrarla, primero anulá la factura con nota de crédito en Facturas.';
  end if;
  if old.perception_invoice_id is not null and exists (
    select 1 from public.invoices f
    where f.id = old.perception_invoice_id and f.status in ('pendiente', 'autorizada')
      and not exists (
        select 1 from public.invoices nc
        where nc.related_invoice_id = f.id and nc.kind = 'nota_credito' and nc.status = 'autorizada'
      )
  ) then
    raise exception 'Es la percepción de IIBB de una factura. Se borra sola si anulás la factura con nota de crédito.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Los reportes de ventas leen customer_charges_sales (sin percepciones). Se cambia solo el nombre de la tabla en el
-- cuerpo que está en la base, así no se pisa ningún arreglo posterior de esas funciones.
do $mig$
declare
  v_fn text;
  v_oid oid;
  v_def text;
  v_new text;
begin
  foreach v_fn in array array['accounting_month', 'close_profitability_period', 'period_result_report'] loop
    for v_oid in
      select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = v_fn
    loop
      v_def := pg_get_functiondef(v_oid);
      v_new := regexp_replace(v_def, 'public\.customer_charges(\s)', 'public.customer_charges_sales\1', 'g');
      if v_new = v_def then
        raise notice '293: % no lee customer_charges, queda igual', v_fn;
      else
        execute v_new;
      end if;
    end loop;
  end loop;
end
$mig$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3) Quién desposta
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.set_carcass_batch_butcher(p_batch_id uuid, p_employee_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch public.carcass_batches%rowtype;
begin
  perform public.require_plan('estandar');
  v_batch := public.carcass_caller_batch(p_batch_id);
  if p_employee_id is not null and not exists (
    select 1 from public.employees where id = p_employee_id and company_id = v_batch.company_id
  ) then
    raise exception 'Empleado inválido';
  end if;
  update public.carcass_batches set butcher_employee_id = p_employee_id where id = v_batch.id;
end;
$$;
revoke all on function public.set_carcass_batch_butcher(uuid, uuid) from public, anon;
grant execute on function public.set_carcass_batch_butcher(uuid, uuid) to authenticated;

-- Rinde por carnicero: solo reses con cortes y todos pesados de verdad (ninguno repartido por promedio).
-- usable_kg = cortes con precio de venta (lo que se vende); cuts_kg = todo lo que se pesó (con hueso y grasa).
create or replace function public.carcass_butcher_yields(p_branch_id uuid, p_from date, p_to date)
returns table (
  butcher_employee_id uuid,
  butcher_name text,
  animal_type text,
  batches int,
  total_kg numeric,
  cuts_kg numeric,
  usable_kg numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
begin
  perform public.require_plan('estandar');
  if v_user_id is null then raise exception 'Usuario no autenticado'; end if;
  select company_id into v_company_id from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then raise exception 'Perfil inválido'; end if;

  return query
  with b as (
    select cb.id, cb.butcher_employee_id, cb.animal_type, cb.total_weight
    from public.carcass_batches cb
    where cb.company_id = v_company_id
      and (p_branch_id is null or cb.branch_id = p_branch_id)
      and cb.batch_date between p_from and p_to
      and cb.total_weight > 0
      and exists (select 1 from public.carcass_cuts c where c.batch_id = cb.id and c.weight > 0)
      and not exists (select 1 from public.carcass_cuts c where c.batch_id = cb.id and c.from_template)
  ), k as (
    select b.id,
           coalesce(sum(c.weight), 0) as cuts_kg,
           coalesce(sum(c.weight) filter (where c.unit_price > 0), 0) as usable_kg
    from b join public.carcass_cuts c on c.batch_id = b.id
    group by b.id
  )
  select b.butcher_employee_id, e.full_name, b.animal_type, count(*)::int,
         round(sum(b.total_weight), 3), round(sum(k.cuts_kg), 3), round(sum(k.usable_kg), 3)
  from b
  join k on k.id = b.id
  left join public.employees e on e.id = b.butcher_employee_id
  group by b.butcher_employee_id, e.full_name, b.animal_type
  order by e.full_name nulls last, b.animal_type;
end;
$$;
revoke all on function public.carcass_butcher_yields(uuid, date, date) from public, anon;
grant execute on function public.carcass_butcher_yields(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('293_cliente_mayorista') on conflict do nothing;
