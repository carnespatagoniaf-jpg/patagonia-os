-- 255: Supermercado, etapa 3 (pedido del dueño 01/12/2026): promociones y precios por proveedor.
--
-- 1) PROMOCIONES (promotions): las arma el dueño, un administrador o el encargado; la caja las aplica sola (la cuenta la
--    hace la web, igual sin internet: features/pricing/promotions.ts) como descuento de cada renglón o del ticket, que
--    create_pos_sale ya acepta (087). Tipos:
--      * 'nxm'        lleva N, paga M (2x1, 3x2). Se puede mezclar productos del alcance: salen gratis los más baratos.
--      * 'nth_pct'    la unidad N al X % (segunda al 50 %).
--      * 'qty_price'  desde Q unidades (o kilos), cada una a $P.
--      * 'pct'        X % de descuento en esos productos.
--      * 'payment_pct' X % de todo el ticket pagando con una cuenta (tarjeta, billetera, banco), con tope opcional.
--    Alcance: productos (product_ids) y/o rubros (category_ids); vacío = todo (solo para 'pct' y 'payment_pct').
--    Cuándo: días de la semana (1 = lunes … 7 = domingo; vacío = todos), desde/hasta (opcionales), sucursales (vacío =
--    todas). Se apagan sin borrarse.
-- 2) products_by_supplier(proveedor): los productos que se le compraron (Compras), para el aumento por proveedor.

create table if not exists public.promotions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (length(name) between 1 and 80),
  kind text not null check (kind in ('nxm', 'nth_pct', 'qty_price', 'pct', 'payment_pct')),
  n integer check (n is null or n between 2 and 100),
  m integer check (m is null or m between 1 and 99),
  pct numeric(5,2) check (pct is null or (pct > 0 and pct <= 100)),
  min_qty numeric(10,3) check (min_qty is null or min_qty > 0),
  price numeric(14,2) check (price is null or price >= 0),
  cap numeric(14,2) check (cap is null or cap > 0),
  account_id uuid references public.treasury_accounts(id),
  product_ids uuid[] not null default '{}',
  category_ids uuid[] not null default '{}',
  branch_ids uuid[] not null default '{}',
  weekdays smallint[] not null default '{}',
  starts_on date,
  ends_on date,
  active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on),
  check (
    (kind = 'nxm' and n is not null and m is not null and m < n)
    or (kind = 'nth_pct' and n is not null and pct is not null)
    or (kind = 'qty_price' and min_qty is not null and price is not null)
    or (kind = 'pct' and pct is not null)
    or (kind = 'payment_pct' and pct is not null and account_id is not null)
  )
);
create index if not exists promotions_company on public.promotions (company_id, active);

alter table public.promotions enable row level security;
revoke all on public.promotions from anon, authenticated;
grant select on public.promotions to authenticated;
drop policy if exists promotions_company_read on public.promotions;
create policy promotions_company_read on public.promotions for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.promotions;
create trigger zz_accountant_readonly before insert or update or delete on public.promotions
  for each statement execute function public.accountant_readonly_guard();

-- Guardar (nueva si p_id es null). p: {name, kind, n, m, pct, min_qty, price, cap, account_id, product_ids, category_ids,
-- branch_ids, weekdays, starts_on, ends_on, active}.
create or replace function public.save_promotion(p_id uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid;
  v_role text;
  v_id uuid := p_id;
  v_products uuid[] := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(p->'product_ids', '[]')) x), '{}');
  v_categories uuid[] := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(p->'category_ids', '[]')) x), '{}');
  v_branches uuid[] := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(p->'branch_ids', '[]')) x), '{}');
  v_days smallint[] := coalesce((select array_agg(distinct x::smallint) from jsonb_array_elements_text(coalesce(p->'weekdays', '[]')) x), '{}');
  v_kind text := p->>'kind';
  v_account uuid := nullif(p->>'account_id', '')::uuid;
begin
  select company_id, role into v_company, v_role from public.profiles where id = v_user and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado arman promociones'; end if;

  if exists (select 1 from unnest(v_products) x where not exists (select 1 from public.products where id = x and company_id = v_company)) then
    raise exception 'Algún producto no es de tu empresa';
  end if;
  if exists (select 1 from unnest(v_categories) x where not exists (select 1 from public.product_categories where id = x and company_id = v_company)) then
    raise exception 'Algún rubro no es de tu empresa';
  end if;
  if exists (select 1 from unnest(v_branches) x where not exists (select 1 from public.branches where id = x and company_id = v_company)) then
    raise exception 'Alguna sucursal no es de tu empresa';
  end if;
  if exists (select 1 from unnest(v_days) d where d < 1 or d > 7) then raise exception 'Días inválidos'; end if;
  if v_account is not null and not exists (select 1 from public.treasury_accounts where id = v_account and company_id = v_company) then
    raise exception 'Cuenta inválida';
  end if;
  if v_kind in ('nxm', 'nth_pct', 'qty_price') and cardinality(v_products) = 0 and cardinality(v_categories) = 0 then
    raise exception 'Elegí los productos o rubros de la promoción';
  end if;

  if v_id is null then
    insert into public.promotions (company_id, name, kind, n, m, pct, min_qty, price, cap, account_id, product_ids, category_ids, branch_ids,
                                   weekdays, starts_on, ends_on, active, created_by)
    values (v_company, trim(p->>'name'), v_kind, (p->>'n')::int, (p->>'m')::int, (p->>'pct')::numeric, (p->>'min_qty')::numeric,
            (p->>'price')::numeric, (p->>'cap')::numeric, v_account, v_products, v_categories, v_branches, v_days,
            nullif(p->>'starts_on', '')::date, nullif(p->>'ends_on', '')::date, coalesce((p->>'active')::boolean, true), v_user)
    returning id into v_id;
  else
    update public.promotions
    set name = trim(p->>'name'), kind = v_kind, n = (p->>'n')::int, m = (p->>'m')::int, pct = (p->>'pct')::numeric,
        min_qty = (p->>'min_qty')::numeric, price = (p->>'price')::numeric, cap = (p->>'cap')::numeric, account_id = v_account,
        product_ids = v_products, category_ids = v_categories, branch_ids = v_branches, weekdays = v_days,
        starts_on = nullif(p->>'starts_on', '')::date, ends_on = nullif(p->>'ends_on', '')::date,
        active = coalesce((p->>'active')::boolean, true), updated_at = now()
    where id = v_id and company_id = v_company;
    if not found then raise exception 'Promoción inválida'; end if;
  end if;

  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, v_user, case when p_id is null then 'promotion.create' else 'promotion.update' end, 'promotion', v_id::text, p);
  return v_id;
end;
$$;
revoke all on function public.save_promotion(uuid, jsonb) from public, anon;
grant execute on function public.save_promotion(uuid, jsonb) to authenticated;

create or replace function public.set_promotion_active(p_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid;
  v_role text;
begin
  select company_id, role into v_company, v_role from public.profiles where id = v_user and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  update public.promotions set active = coalesce(p_active, false), updated_at = now() where id = p_id and company_id = v_company;
  if not found then raise exception 'Promoción inválida'; end if;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, v_user, 'promotion.active', 'promotion', p_id::text, jsonb_build_object('active', p_active));
end;
$$;
revoke all on function public.set_promotion_active(uuid, boolean) from public, anon;
grant execute on function public.set_promotion_active(uuid, boolean) to authenticated;

-- Productos que se le compraron a un proveedor (Compras), para "Actualizar precios" por proveedor.
create or replace function public.products_by_supplier(p_supplier_id uuid)
returns table (product_id uuid, last_purchase date)
language sql
stable
security definer
set search_path = public
as $$
  select pi.product_id, max(pu.purchase_date)::date
  from public.purchase_items pi
  join public.purchases pu on pu.id = pi.purchase_id
  where pu.company_id = public.current_company_id() and pu.supplier_id = p_supplier_id and pi.product_id is not null
  group by pi.product_id;
$$;
revoke all on function public.products_by_supplier(uuid) from public, anon;
grant execute on function public.products_by_supplier(uuid) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('255_super_promociones') on conflict do nothing;
