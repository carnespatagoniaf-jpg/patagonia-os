-- 257: Supermercado, etapa 6a (pedido del dueño 01/12/2026): padrones de Ingresos Brutos y configuración de agente.
-- NO cambia ninguna factura: deja cargado de quién se percibe y cuánto, para aplicarlo cuando el contador confirme las
-- reglas (docs/SUPERMERCADO.md, "Etapa 6").
--
--   * iibb_agent_settings: en qué provincias la empresa es agente de percepción o retención, con el mínimo y la base
--     que indique el contador. Solo dueño o administrador.
--   * iibb_padron: la alícuota de cada CUIT por provincia y período (el padrón que publica cada provincia). La web lo
--     carga filtrado a los CUIT de los clientes de la empresa (los padrones enteros tienen millones de renglones).
--   * customer_iibb_rates(fecha): la alícuota vigente de cada cliente con CUIT, por provincia.

create table if not exists public.iibb_agent_settings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  jurisdiction text not null check (length(jurisdiction) between 2 and 40),
  regime text not null check (regime in ('percepcion', 'retencion')),
  active boolean not null default false,
  min_base numeric(14,2) not null default 0 check (min_base >= 0),
  base_kind text not null default 'neto' check (base_kind in ('neto', 'total')),
  default_rate numeric(6,3) check (default_rate is null or (default_rate >= 0 and default_rate <= 20)),
  notes text,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (company_id, jurisdiction, regime)
);

create table if not exists public.iibb_padron (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  jurisdiction text not null,
  regime text not null check (regime in ('percepcion', 'retencion')),
  cuit text not null check (cuit ~ '^[0-9]{11}$'),
  rate numeric(6,3) not null check (rate >= 0 and rate <= 20),
  valid_from date not null,
  valid_to date not null,
  imported_by uuid references auth.users(id),
  imported_at timestamptz not null default now(),
  check (valid_to >= valid_from),
  unique (company_id, jurisdiction, regime, cuit, valid_from)
);
create index if not exists iibb_padron_lookup on public.iibb_padron (company_id, cuit, valid_from, valid_to);

alter table public.iibb_agent_settings enable row level security;
alter table public.iibb_padron enable row level security;
revoke all on public.iibb_agent_settings, public.iibb_padron from anon, authenticated;
grant select on public.iibb_agent_settings, public.iibb_padron to authenticated;
drop policy if exists iibb_agent_settings_company_read on public.iibb_agent_settings;
create policy iibb_agent_settings_company_read on public.iibb_agent_settings for select to authenticated using (company_id = public.current_company_id());
drop policy if exists iibb_padron_company_read on public.iibb_padron;
create policy iibb_padron_company_read on public.iibb_padron for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.iibb_agent_settings;
create trigger zz_accountant_readonly before insert or update or delete on public.iibb_agent_settings
  for each statement execute function public.accountant_readonly_guard();
drop trigger if exists zz_accountant_readonly on public.iibb_padron;
create trigger zz_accountant_readonly before insert or update or delete on public.iibb_padron
  for each statement execute function public.accountant_readonly_guard();

create or replace function public.iibb_owner_caller(out company_id uuid, out user_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  user_id := auth.uid();
  if user_id is null then raise exception 'Usuario no autenticado'; end if;
  select p.company_id, p.role into company_id, v_role from public.profiles p where p.id = user_id and p.active = true;
  if company_id is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
end;
$$;
revoke all on function public.iibb_owner_caller() from public, anon, authenticated;

create or replace function public.save_iibb_agent_setting(
  p_jurisdiction text, p_regime text, p_active boolean, p_min_base numeric, p_base_kind text, p_default_rate numeric, p_notes text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_id uuid;
begin
  select * into c from public.iibb_owner_caller();
  if nullif(trim(coalesce(p_jurisdiction, '')), '') is null then raise exception 'Elegí la provincia'; end if;
  insert into public.iibb_agent_settings (company_id, jurisdiction, regime, active, min_base, base_kind, default_rate, notes, updated_by)
  values (c.company_id, trim(p_jurisdiction), p_regime, coalesce(p_active, false), coalesce(p_min_base, 0), coalesce(p_base_kind, 'neto'),
          p_default_rate, nullif(trim(coalesce(p_notes, '')), ''), c.user_id)
  on conflict (company_id, jurisdiction, regime) do update
    set active = excluded.active, min_base = excluded.min_base, base_kind = excluded.base_kind, default_rate = excluded.default_rate,
        notes = excluded.notes, updated_by = excluded.updated_by, updated_at = now()
  returning id into v_id;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, c.user_id, 'iibb.agent_setting', 'iibb_agent_setting', v_id::text,
          jsonb_build_object('jurisdiction', p_jurisdiction, 'regime', p_regime, 'active', p_active, 'min_base', p_min_base, 'base_kind', p_base_kind, 'default_rate', p_default_rate));
  return v_id;
end;
$$;
revoke all on function public.save_iibb_agent_setting(text, text, boolean, numeric, text, numeric, text) from public, anon;
grant execute on function public.save_iibb_agent_setting(text, text, boolean, numeric, text, numeric, text) to authenticated;

-- Carga un padrón (ya filtrado a los clientes): reemplaza lo de esa provincia, régimen y período.
-- p_rows: [{cuit, rate, valid_from, valid_to}] (hasta 50.000 por llamada).
create or replace function public.import_iibb_padron(p_jurisdiction text, p_regime text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_from date;
  v_to date;
  v_count integer;
begin
  select * into c from public.iibb_owner_caller();
  if p_regime not in ('percepcion', 'retencion') then raise exception 'Régimen inválido'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Formato inválido'; end if;
  if jsonb_array_length(p_rows) > 50000 then raise exception 'Hasta 50.000 renglones por vez'; end if;
  select min((r->>'valid_from')::date), max((r->>'valid_to')::date) into v_from, v_to from jsonb_array_elements(p_rows) r;
  if v_from is not null then
    delete from public.iibb_padron
    where company_id = c.company_id and jurisdiction = trim(p_jurisdiction) and regime = p_regime
      and valid_from >= v_from and valid_to <= v_to;
  end if;
  insert into public.iibb_padron (company_id, jurisdiction, regime, cuit, rate, valid_from, valid_to, imported_by)
  select c.company_id, trim(p_jurisdiction), p_regime, r->>'cuit', round((r->>'rate')::numeric, 3), (r->>'valid_from')::date, (r->>'valid_to')::date, c.user_id
  from jsonb_array_elements(p_rows) r
  on conflict (company_id, jurisdiction, regime, cuit, valid_from) do update set rate = excluded.rate, valid_to = excluded.valid_to, imported_at = now();
  get diagnostics v_count = row_count;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, c.user_id, 'iibb.padron_import', 'iibb_padron', null,
          jsonb_build_object('jurisdiction', p_jurisdiction, 'regime', p_regime, 'rows', v_count, 'from', v_from, 'to', v_to));
  return jsonb_build_object('rows', v_count, 'from', v_from, 'to', v_to);
end;
$$;
revoke all on function public.import_iibb_padron(text, text, jsonb) from public, anon;
grant execute on function public.import_iibb_padron(text, text, jsonb) to authenticated;

-- Alícuota vigente de cada cliente con CUIT, por provincia y régimen, en una fecha.
create or replace function public.customer_iibb_rates(p_date date default null)
returns table (customer_id uuid, customer_name text, cuit text, jurisdiction text, regime text, rate numeric, valid_to date)
language sql
stable
security definer
set search_path = public
as $$
  select cu.id, cu.name, regexp_replace(cu.tax_id, '\D', '', 'g'), p.jurisdiction, p.regime, p.rate, p.valid_to
  from public.customers cu
  join public.iibb_padron p
    on p.company_id = cu.company_id and p.cuit = regexp_replace(cu.tax_id, '\D', '', 'g')
   and coalesce(p_date, public.today_ar()) between p.valid_from and p.valid_to
  where cu.company_id = public.current_company_id() and cu.active and cu.tax_id is not null;
$$;
revoke all on function public.customer_iibb_rates(date) from public, anon;
grant execute on function public.customer_iibb_rates(date) to authenticated;

insert into public.schema_migrations (version) values ('257_super_padrones_iibb') on conflict do nothing;
