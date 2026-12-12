-- 265: Cupones (Supermercado, pedido del dueño 01/12/2026: competir con los sistemas de cadena).
--
-- Una CAMPAÑA define el descuento: % (con tope en pesos opcional) o monto fijo, compra mínima y fechas. Sus códigos:
--   * un código general (ej. VERANO10) que sirve para muchas compras, con tope de usos opcional, o
--   * N códigos de un solo uso generados por el sistema (para repartir, mandar por WhatsApp o imprimir).
-- En la caja: la cajera escribe el código y la base lo RESERVA (reserve_coupon: así dos cajas no usan a la vez el
-- mismo código de un uso); al cobrar se CONFIRMA con la venta (confirm_coupon_use) y si el ticket se cancela se
-- LIBERA (release_coupon_use). Una reserva sin confirmar vence a los 30 minutos (p. ej. una venta que quedó sin
-- internet): deja de contar como uso. El descuento va como descuento del ticket (como los puntos, 258).

create table if not exists public.coupon_campaigns (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (length(btrim(name)) between 1 and 80),
  kind text not null check (kind in ('pct', 'monto')),
  value numeric(12,2) not null check (value > 0),
  max_discount numeric(12,2) check (max_discount is null or max_discount > 0),
  min_purchase numeric(12,2) not null default 0 check (min_purchase >= 0),
  starts_on date,
  ends_on date,
  single_use boolean not null default false,
  max_uses integer check (max_uses is null or max_uses > 0),
  active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (kind <> 'pct' or value <= 100),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);
create index if not exists coupon_campaigns_company on public.coupon_campaigns (company_id, created_at desc);

create table if not exists public.coupons (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  campaign_id uuid not null references public.coupon_campaigns(id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9-]{4,24}$'),
  created_at timestamptz not null default now(),
  unique (company_id, code)
);
create index if not exists coupons_campaign on public.coupons (campaign_id);

create table if not exists public.coupon_uses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  coupon_id uuid not null references public.coupons(id) on delete cascade,
  branch_id uuid references public.branches(id),
  status text not null default 'reservado' check (status in ('reservado', 'usado', 'liberado')),
  sale_id uuid references public.pos_sales(id),
  discount numeric(12,2),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz
);
create index if not exists coupon_uses_coupon on public.coupon_uses (coupon_id, status);
create unique index if not exists coupon_uses_one_per_sale on public.coupon_uses (sale_id) where sale_id is not null;

alter table public.coupon_campaigns enable row level security;
alter table public.coupons enable row level security;
alter table public.coupon_uses enable row level security;
revoke all on public.coupon_campaigns, public.coupons, public.coupon_uses from anon, authenticated;
grant select on public.coupon_campaigns, public.coupons, public.coupon_uses to authenticated;
drop policy if exists coupon_campaigns_company_read on public.coupon_campaigns;
create policy coupon_campaigns_company_read on public.coupon_campaigns for select to authenticated using (company_id = public.current_company_id());
-- Los códigos (que valen plata) y los usos: solo dueño, administrador o encargado. La caja usa las funciones.
drop policy if exists coupons_company_read on public.coupons;
create policy coupons_company_read on public.coupons for select to authenticated
  using (company_id = public.current_company_id()
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role in ('owner', 'admin', 'manager')));
drop policy if exists coupon_uses_company_read on public.coupon_uses;
create policy coupon_uses_company_read on public.coupon_uses for select to authenticated
  using (company_id = public.current_company_id()
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role in ('owner', 'admin', 'manager')));
do $$
declare t text;
begin
  foreach t in array array['coupon_campaigns', 'coupons', 'coupon_uses'] loop
    execute format('drop trigger if exists zz_accountant_readonly on public.%I', t);
    execute format('create trigger zz_accountant_readonly before insert or update or delete on public.%I for each statement execute function public.accountant_readonly_guard()', t);
  end loop;
end $$;

-- Usos que cuentan: confirmados + reservas de los últimos 30 minutos.
create or replace function public.coupon_uses_count(p_coupon_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from public.coupon_uses
  where coupon_id = p_coupon_id and (status = 'usado' or (status = 'reservado' and created_at > now() - interval '30 minutes'));
$$;
revoke all on function public.coupon_uses_count(uuid) from public, anon, authenticated;

create or replace function public.coupon_campaign_uses_count(p_campaign_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from public.coupon_uses u join public.coupons c on c.id = u.coupon_id
  where c.campaign_id = p_campaign_id and (u.status = 'usado' or (u.status = 'reservado' and u.created_at > now() - interval '30 minutes'));
$$;
revoke all on function public.coupon_campaign_uses_count(uuid) from public, anon, authenticated;

-- Descuento de un cupón sobre un total (la misma cuenta que hace la caja, coupons.ts).
create or replace function public.coupon_discount(p_kind text, p_value numeric, p_max numeric, p_total numeric)
returns numeric
language sql
immutable
as $$
  select greatest(0, least(coalesce(p_total, 0),
    case when p_kind = 'pct' then least(round(coalesce(p_total, 0) * p_value / 100), coalesce(p_max, 1e12)) else p_value end));
$$;

-- Crear una campaña. p_code: el código general (si no es de un solo uso); p_count: cuántos códigos de un uso generar.
-- Devuelve el id de la campaña.
create or replace function public.create_coupon_campaign(
  p_name text, p_kind text, p_value numeric, p_max_discount numeric, p_min_purchase numeric,
  p_starts_on date, p_ends_on date, p_single_use boolean, p_code text, p_count integer, p_max_uses integer
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_id uuid;
  v_code text;
  v_made integer := 0;
  v_tries integer := 0;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  if p_kind not in ('pct', 'monto') then raise exception 'Tipo de descuento inválido'; end if;
  if p_value is null or p_value <= 0 or (p_kind = 'pct' and p_value > 100) then raise exception 'El descuento tiene que ser mayor que cero (y hasta 100 %%)'; end if;
  if p_ends_on is not null and p_ends_on < public.today_ar() then raise exception 'La fecha de fin ya pasó'; end if;

  insert into public.coupon_campaigns (company_id, name, kind, value, max_discount, min_purchase, starts_on, ends_on, single_use, max_uses, created_by)
  values (v_company, btrim(p_name), p_kind, round(p_value, 2), nullif(round(coalesce(p_max_discount, 0), 2), 0), round(greatest(coalesce(p_min_purchase, 0), 0), 2),
    p_starts_on, p_ends_on, coalesce(p_single_use, false), case when coalesce(p_single_use, false) then null else p_max_uses end, auth.uid())
  returning id into v_id;

  if coalesce(p_single_use, false) then
    if p_count is null or p_count < 1 or p_count > 5000 then raise exception 'Cantidad de códigos: de 1 a 5.000'; end if;
    while v_made < p_count loop
      v_tries := v_tries + 1;
      if v_tries > p_count * 20 then raise exception 'No se pudieron generar los códigos'; end if;
      v_code := '';
      for i in 1..8 loop
        v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::integer, 1);
      end loop;
      insert into public.coupons (company_id, campaign_id, code) values (v_company, v_id, v_code) on conflict (company_id, code) do nothing;
      if found then v_made := v_made + 1; end if;
    end loop;
  else
    v_code := upper(btrim(coalesce(p_code, '')));
    if v_code !~ '^[A-Z0-9-]{4,24}$' then raise exception 'El código: de 4 a 24 letras o números, sin espacios'; end if;
    if exists (select 1 from public.coupons where company_id = v_company and code = v_code) then raise exception 'Ese código ya existe'; end if;
    insert into public.coupons (company_id, campaign_id, code) values (v_company, v_id, v_code);
  end if;

  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, auth.uid(), 'coupon.campaign_create', 'coupon_campaign', v_id::text,
    jsonb_build_object('name', p_name, 'kind', p_kind, 'value', p_value, 'single_use', coalesce(p_single_use, false), 'codes', greatest(v_made, 1)));
  return v_id;
end;
$$;
revoke all on function public.create_coupon_campaign(text, text, numeric, numeric, numeric, date, date, boolean, text, integer, integer) from public, anon;
grant execute on function public.create_coupon_campaign(text, text, numeric, numeric, numeric, date, date, boolean, text, integer, integer) to authenticated;

create or replace function public.set_coupon_campaign_active(p_campaign_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  update public.coupon_campaigns set active = coalesce(p_active, false) where id = p_campaign_id and company_id = v_company;
  if not found then raise exception 'Campaña inválida'; end if;
end;
$$;
revoke all on function public.set_coupon_campaign_active(uuid, boolean) from public, anon;
grant execute on function public.set_coupon_campaign_active(uuid, boolean) to authenticated;

-- La caja reserva el cupón para el ticket. {ok, use_id, name, kind, value, max_discount, min_purchase, discount} o
-- {ok:false, error}. p_total: el total del ticket antes del cupón.
create or replace function public.reserve_coupon(p_code text, p_total numeric, p_branch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_coupon public.coupons%rowtype;
  v_c public.coupon_campaigns%rowtype;
  v_use uuid;
  v_code text := upper(btrim(coalesce(p_code, '')));
begin
  select company_id into v_company from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company) then raise exception 'Sucursal inválida'; end if;
  select * into v_coupon from public.coupons where company_id = v_company and code = v_code for update;
  if v_coupon.id is null then return jsonb_build_object('ok', false, 'error', 'Ese cupón no existe.'); end if;
  select * into v_c from public.coupon_campaigns where id = v_coupon.campaign_id;
  if not v_c.active then return jsonb_build_object('ok', false, 'error', 'Ese cupón está dado de baja.'); end if;
  if v_c.starts_on is not null and public.today_ar() < v_c.starts_on then
    return jsonb_build_object('ok', false, 'error', 'Ese cupón vale desde el ' || to_char(v_c.starts_on, 'DD/MM/YYYY') || '.');
  end if;
  if v_c.ends_on is not null and public.today_ar() > v_c.ends_on then
    return jsonb_build_object('ok', false, 'error', 'Ese cupón venció el ' || to_char(v_c.ends_on, 'DD/MM/YYYY') || '.');
  end if;
  if coalesce(p_total, 0) < v_c.min_purchase then
    return jsonb_build_object('ok', false, 'error', 'Ese cupón vale con compras desde $' || to_char(v_c.min_purchase, 'FM999G999G990') || '.');
  end if;
  if v_c.single_use and public.coupon_uses_count(v_coupon.id) > 0 then
    return jsonb_build_object('ok', false, 'error', 'Ese cupón ya se usó.');
  end if;
  if v_c.max_uses is not null then
    perform 1 from public.coupon_campaigns where id = v_c.id for update;
    if public.coupon_campaign_uses_count(v_c.id) >= v_c.max_uses then
      return jsonb_build_object('ok', false, 'error', 'Ese cupón ya llegó a su tope de usos.');
    end if;
  end if;
  insert into public.coupon_uses (company_id, coupon_id, branch_id, created_by) values (v_company, v_coupon.id, p_branch_id, auth.uid())
  returning id into v_use;
  return jsonb_build_object('ok', true, 'use_id', v_use, 'code', v_coupon.code, 'name', v_c.name, 'kind', v_c.kind, 'value', v_c.value,
    'max_discount', v_c.max_discount, 'min_purchase', v_c.min_purchase,
    'discount', public.coupon_discount(v_c.kind, v_c.value, v_c.max_discount, p_total));
end;
$$;
revoke all on function public.reserve_coupon(text, numeric, uuid) from public, anon;
grant execute on function public.reserve_coupon(text, numeric, uuid) to authenticated;

-- Al cobrar: el uso queda confirmado con la venta. El descuento no puede pasar lo que da el cupón sobre el total.
create or replace function public.confirm_coupon_use(p_use_id uuid, p_sale_id uuid, p_discount numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := public.current_company_id();
  v_use public.coupon_uses%rowtype;
  v_c public.coupon_campaigns%rowtype;
  v_sale record;
begin
  if v_company is null then raise exception 'Perfil inválido'; end if;
  select * into v_use from public.coupon_uses where id = p_use_id and company_id = v_company for update;
  if v_use.id is null then raise exception 'Uso de cupón inválido'; end if;
  if v_use.status = 'usado' then
    if v_use.sale_id = p_sale_id then return; end if;
    raise exception 'Ese cupón ya se usó en otra venta';
  end if;
  select id, total, discount_amount into v_sale from public.pos_sales where id = p_sale_id and company_id = v_company and voided_at is null;
  if v_sale.id is null then raise exception 'Venta inválida'; end if;
  select cc.* into v_c from public.coupon_campaigns cc join public.coupons c on c.campaign_id = cc.id where c.id = v_use.coupon_id;
  -- El total de la venta ya tiene los descuentos (cupón, puntos, a mano): el tope se calcula sobre el total antes de ellos.
  if coalesce(p_discount, 0) < 0 or coalesce(p_discount, 0) > public.coupon_discount(v_c.kind, v_c.value, v_c.max_discount, v_sale.total + greatest(coalesce(v_sale.discount_amount, 0), coalesce(p_discount, 0))) + 1 then
    raise exception 'El descuento del cupón no corresponde';
  end if;
  update public.coupon_uses set status = 'usado', sale_id = p_sale_id, discount = round(coalesce(p_discount, 0), 2), confirmed_at = now() where id = p_use_id;
end;
$$;
revoke all on function public.confirm_coupon_use(uuid, uuid, numeric) from public, anon;
grant execute on function public.confirm_coupon_use(uuid, uuid, numeric) to authenticated;

-- El ticket se canceló o se sacó el cupón: el código vuelve a quedar libre.
create or replace function public.release_coupon_use(p_use_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.coupon_uses set status = 'liberado'
  where id = p_use_id and company_id = public.current_company_id() and status = 'reservado';
end;
$$;
revoke all on function public.release_coupon_use(uuid) from public, anon;
grant execute on function public.release_coupon_use(uuid) to authenticated;

-- Las campañas con su uso (dueño, administrador o encargado).
create or replace function public.coupon_campaigns_report()
returns table (id uuid, name text, kind text, value numeric, max_discount numeric, min_purchase numeric, starts_on date, ends_on date,
  single_use boolean, max_uses integer, active boolean, created_at timestamptz, codes integer, used integer, discount_total numeric, sales_total numeric, first_code text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
begin
  select pr.company_id, pr.role into v_company, v_role from public.profiles pr where pr.id = auth.uid() and pr.active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  return query
  select cc.id, cc.name, cc.kind, cc.value, cc.max_discount, cc.min_purchase, cc.starts_on, cc.ends_on, cc.single_use, cc.max_uses, cc.active, cc.created_at,
    (select count(*)::integer from public.coupons c where c.campaign_id = cc.id),
    (select count(*)::integer from public.coupon_uses u join public.coupons c on c.id = u.coupon_id where c.campaign_id = cc.id and u.status = 'usado'),
    (select coalesce(sum(u.discount), 0) from public.coupon_uses u join public.coupons c on c.id = u.coupon_id where c.campaign_id = cc.id and u.status = 'usado'),
    (select coalesce(sum(s.total), 0) from public.coupon_uses u join public.coupons c on c.id = u.coupon_id join public.pos_sales s on s.id = u.sale_id
      where c.campaign_id = cc.id and u.status = 'usado' and s.voided_at is null),
    (select min(c.code) from public.coupons c where c.campaign_id = cc.id)
  from public.coupon_campaigns cc
  where cc.company_id = v_company
  order by cc.created_at desc;
end;
$$;
revoke all on function public.coupon_campaigns_report() from public, anon;
grant execute on function public.coupon_campaigns_report() to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('265_super_cupones') on conflict do nothing;
