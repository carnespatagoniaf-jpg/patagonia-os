-- 290: Reportes etapa 2 (2026-12-06): precio sugerido por corte, alerta "subió el costo y el precio quedó igual"
-- y plazo de pago por proveedor. Respuestas del dueño (2026-11-28):
--   * Margen objetivo por categoría, sobre el costo (igual que la ficha de Stock: costo $6.000 + 35% = $8.100).
--     Uno "general" (category_id null) vale para las categorías sin el suyo y los productos sin categoría.
--   * Alerta cuando el costo subió 5% o más desde la última vez que se cambió el precio.
--   * Plazo de pago por proveedor, opcional.
-- Solo el dueño y el administrador ven costos y márgenes (288). No cambia datos existentes.

-- ---------------------------------------------------------------- historial de costos
-- Igual que product_price_history (179): se llena sola con un trigger cada vez que cambia products.cost
-- (despostes, cambios de precios masivos, recetas o a mano). Empieza vacía: las alertas por costo salen
-- desde hoy; para lo comprado se usan además las compras, que ya tienen historia.
create table if not exists public.product_cost_history (
  id bigserial primary key,
  company_id uuid not null,
  product_id uuid not null,
  old_cost numeric(14,2),
  new_cost numeric(14,2),
  changed_at timestamptz not null default now()
);
create index if not exists product_cost_history_product_idx on public.product_cost_history (product_id, changed_at);
alter table public.product_cost_history enable row level security;
-- Sin políticas: nadie la lee ni la escribe desde la web; la usan el trigger y price_check.

create or replace function public.track_product_cost_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.product_cost_history (company_id, product_id, old_cost, new_cost)
  values (new.company_id, new.id, old.cost, new.cost);
  return null;
end;
$$;
revoke all on function public.track_product_cost_change() from public, anon, authenticated;

drop trigger if exists products_cost_history on public.products;
create trigger products_cost_history
after update of cost on public.products
for each row when (old.cost is distinct from new.cost)
execute function public.track_product_cost_change();

-- ---------------------------------------------------------------- margen que quiere ganar
create table if not exists public.profit_targets (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  category_id uuid references public.product_categories(id) on delete cascade,
  margin numeric(6,2) not null check (margin >= 0 and margin <= 500),
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);
create unique index if not exists profit_targets_company_category
  on public.profit_targets (company_id, coalesce(category_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.profit_targets enable row level security;

drop policy if exists profit_targets_owner_read on public.profit_targets;
create policy profit_targets_owner_read on public.profit_targets for select
using (
  company_id = (select public.current_company_id())
  and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.active and pr.role in ('owner', 'admin'))
);
-- Se escribe solo con set_profit_target.

do $mig$
begin
  if exists (select 1 from pg_proc where proname = 'accountant_readonly_guard') then
    execute 'drop trigger if exists zz_accountant_readonly on public.product_cost_history';
    execute 'create trigger zz_accountant_readonly before insert or update or delete on public.product_cost_history for each statement execute function public.accountant_readonly_guard()';
    execute 'drop trigger if exists zz_accountant_readonly on public.profit_targets';
    execute 'create trigger zz_accountant_readonly before insert or update or delete on public.profit_targets for each statement execute function public.accountant_readonly_guard()';
  end if;
end
$mig$;

-- p_category_id null = el margen general. p_margin null = sacarlo.
create or replace function public.set_profit_target(p_category_id uuid, p_margin numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_role text;
begin
  select pr.company_id, pr.role into v_company_id, v_role
  from public.profiles pr where pr.id = auth.uid() and pr.active = true;
  if v_company_id is null or v_role not in ('owner', 'admin') then
    raise exception 'Solo el dueño o el administrador cargan el margen';
  end if;
  if p_category_id is not null and not exists (
    select 1 from public.product_categories c where c.id = p_category_id and c.company_id = v_company_id
  ) then
    raise exception 'Categoría inválida';
  end if;
  if p_margin is not null and (p_margin < 0 or p_margin > 500) then
    raise exception 'El margen tiene que estar entre 0 y 500%%';
  end if;

  delete from public.profit_targets t
  where t.company_id = v_company_id and t.category_id is not distinct from p_category_id;
  if p_margin is not null then
    insert into public.profit_targets (company_id, category_id, margin, updated_by)
    values (v_company_id, p_category_id, round(p_margin, 2), auth.uid());
  end if;
end;
$$;
revoke all on function public.set_profit_target(uuid, numeric) from public, anon;
grant execute on function public.set_profit_target(uuid, numeric) to authenticated;

-- ---------------------------------------------------------------- plazo de pago por proveedor
alter table public.suppliers
  add column if not exists payment_term_days integer check (payment_term_days is null or payment_term_days between 0 and 180);

-- p_days null = sin plazo.
create or replace function public.set_supplier_payment_term(p_supplier_id uuid, p_days integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_role text;
begin
  select pr.company_id, pr.role into v_company_id, v_role
  from public.profiles pr where pr.id = auth.uid() and pr.active = true;
  if v_company_id is null or v_role not in ('owner', 'admin') then
    raise exception 'Solo el dueño o el administrador cargan el plazo';
  end if;
  if p_days is not null and (p_days < 0 or p_days > 180) then
    raise exception 'El plazo tiene que estar entre 0 y 180 días';
  end if;
  update public.suppliers set payment_term_days = p_days
  where id = p_supplier_id and company_id = v_company_id;
  if not found then
    raise exception 'Proveedor inválido';
  end if;
end;
$$;
revoke all on function public.set_supplier_payment_term(uuid, integer) from public, anon;
grant execute on function public.set_supplier_payment_term(uuid, integer) to authenticated;

-- ---------------------------------------------------------------- precios: costo de antes y de ahora
-- Una fila por producto activo de la empresa. La pantalla calcula el precio sugerido y la alerta:
--   * cost_before: el costo que tenía cuando se puso el precio de ahora (el old_cost del primer cambio de costo
--     posterior al último cambio de precio). Null = el costo no cambió desde entonces.
--   * buy_now / buy_before: lo que se pagó en la última compra y en la última compra antes de cambiar el precio
--     (si el precio no cambió desde que hay historial, la de hace 60 días). Misma unidad en las dos.
--   * carcass_date: el último desposte de los últimos 60 días donde salió ese corte (el costo viene de ahí).
create or replace function public.price_check()
returns table (
  product_id uuid,
  product_name text,
  product_code text,
  unit text,
  category_id uuid,
  category_name text,
  cost numeric,
  price numeric,
  price_changed_at timestamptz,
  cost_before numeric,
  cost_changed_at timestamptz,
  buy_now numeric,
  buy_now_date date,
  buy_before numeric,
  buy_before_date date,
  carcass_date date
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_role text;
begin
  select pr.company_id, pr.role into v_company_id, v_role
  from public.profiles pr where pr.id = auth.uid() and pr.active = true;
  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;
  if v_role not in ('owner', 'admin') then
    raise exception 'Solo el dueño o el administrador ven los costos';
  end if;

  return query
  with prods as (
    select p.id, p.name, p.code, p.unit, p.category_id, pc.name as category_name, p.cost, p.price_retail,
           (select max(h.changed_at) from public.product_price_history h where h.product_id = p.id) as lpc
    from public.products p
    left join public.product_categories pc on pc.id = p.category_id
    where p.company_id = v_company_id and p.active
  )
  select
    x.id, x.name, x.code, x.unit, x.category_id, x.category_name, x.cost, x.price_retail, x.lpc,
    ch.old_cost,
    (select max(c2.changed_at) from public.product_cost_history c2 where c2.product_id = x.id),
    bn.unit_price, bn.purchase_date,
    bb.unit_price, bb.purchase_date,
    (select max(cb.batch_date) from public.carcass_cuts cc join public.carcass_batches cb on cb.id = cc.batch_id
      where cc.product_id = x.id and cb.company_id = v_company_id and cb.batch_date >= current_date - 60)
  from prods x
  left join lateral (
    select c.old_cost from public.product_cost_history c
    where c.product_id = x.id and (x.lpc is null or c.changed_at > x.lpc)
    order by c.changed_at limit 1
  ) ch on true
  left join lateral (
    select pi.unit_price, pu.purchase_date, pi.unit as u from public.purchase_items pi
    join public.purchases pu on pu.id = pi.purchase_id
    where pi.product_id = x.id and pu.company_id = v_company_id and pu.status = 'active' and pi.unit_price > 0
    order by pu.purchase_date desc, pu.created_at desc limit 1
  ) bn on true
  left join lateral (
    select pi.unit_price, pu.purchase_date from public.purchase_items pi
    join public.purchases pu on pu.id = pi.purchase_id
    where pi.product_id = x.id and pu.company_id = v_company_id and pu.status = 'active' and pi.unit_price > 0
      and pi.unit = bn.u
      and pu.purchase_date <= coalesce(x.lpc::date, current_date - 60)
      and pu.purchase_date < bn.purchase_date
    order by pu.purchase_date desc, pu.created_at desc limit 1
  ) bb on true;
end;
$$;
revoke all on function public.price_check() from public, anon;
grant execute on function public.price_check() to authenticated;

insert into public.schema_migrations (version) values ('290_precios_sugeridos') on conflict do nothing;
