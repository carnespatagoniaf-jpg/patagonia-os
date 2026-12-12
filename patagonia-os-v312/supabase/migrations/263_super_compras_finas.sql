-- 263: Compras finas (Supermercado, pedido del dueño 01/12/2026). Mejora el pedido sugerido de la etapa 4 (256):
--
-- 1) Lo ya pedido y no recibido (órdenes abiertas o parciales de la sucursal, de cualquier proveedor) se descuenta: no
--    se pide dos veces lo mismo.
-- 2) Productos de cada proveedor (supplier_products): con la cantidad por bulto y su código. Se completa sola con cada
--    orden de compra que se guarda (trigger), y entran también los que nunca se le compraron.
-- 3) Cada cuántos días se le pide y cuántos tarda en entregar (suppliers.order_every_days / lead_days): con eso la
--    pantalla calcula cuántos días tiene que cubrir el pedido.
-- 4) purchase_suggestion: en una sola consulta, por producto del proveedor: stock de la sucursal, vendido en el período
--    y en los últimos 7 días, lo pedido sin recibir, el último precio pagado a ESE proveedor y el bulto.

alter table public.suppliers add column if not exists order_every_days integer check (order_every_days is null or order_every_days between 1 and 90);
alter table public.suppliers add column if not exists lead_days integer check (lead_days is null or lead_days between 0 and 60);

create table if not exists public.supplier_products (
  company_id uuid not null references public.companies(id),
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  pack_units numeric(10,3) not null default 1 check (pack_units > 0 and pack_units <= 10000),
  supplier_code text check (supplier_code is null or length(supplier_code) <= 40),
  created_at timestamptz not null default now(),
  primary key (supplier_id, product_id)
);
create index if not exists supplier_products_product on public.supplier_products (company_id, product_id);
alter table public.supplier_products enable row level security;
revoke all on public.supplier_products from anon, authenticated;
grant select on public.supplier_products to authenticated;
drop policy if exists supplier_products_company_read on public.supplier_products;
create policy supplier_products_company_read on public.supplier_products for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.supplier_products;
create trigger zz_accountant_readonly before insert or update or delete on public.supplier_products for each statement execute function public.accountant_readonly_guard();

-- Cada producto de una orden de compra queda como producto de ese proveedor (sin tocar el bulto si ya estaba).
create or replace function public.purchase_order_item_links_supplier()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.supplier_products (company_id, supplier_id, product_id)
  select o.company_id, o.supplier_id, new.product_id from public.purchase_orders o where o.id = new.order_id
  on conflict (supplier_id, product_id) do nothing;
  return new;
end;
$$;
revoke all on function public.purchase_order_item_links_supplier() from public, anon, authenticated;
drop trigger if exists purchase_order_items_link_supplier on public.purchase_order_items;
create trigger purchase_order_items_link_supplier after insert on public.purchase_order_items
  for each row execute function public.purchase_order_item_links_supplier();

-- Lo que se le compró antes de esta migración también queda como producto del proveedor.
insert into public.supplier_products (company_id, supplier_id, product_id)
select distinct pu.company_id, pu.supplier_id, pi.product_id
from public.purchase_items pi
join public.purchases pu on pu.id = pi.purchase_id
join public.products p on p.id = pi.product_id and p.company_id = pu.company_id
where pu.supplier_id is not null and pi.product_id is not null and pu.status = 'active'
on conflict (supplier_id, product_id) do nothing;

-- Sumar, cambiar o sacar productos de un proveedor: [{product_id, pack_units?, supplier_code?, remove?}].
create or replace function public.save_supplier_products(p_supplier_id uuid, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_item jsonb;
  v_n integer := 0;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  if not exists (select 1 from public.suppliers where id = p_supplier_id and company_id = v_company) then raise exception 'Proveedor inválido'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 5000 then
    raise exception 'Productos inválidos';
  end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    if not exists (select 1 from public.products where id = (v_item->>'product_id')::uuid and company_id = v_company) then raise exception 'Producto inválido'; end if;
    if coalesce((v_item->>'remove')::boolean, false) then
      delete from public.supplier_products where supplier_id = p_supplier_id and product_id = (v_item->>'product_id')::uuid;
    else
      if (v_item->>'pack_units') is not null and ((v_item->>'pack_units')::numeric <= 0 or (v_item->>'pack_units')::numeric > 10000) then
        raise exception 'El bulto tiene que ser de 1 a 10.000';
      end if;
      insert into public.supplier_products (company_id, supplier_id, product_id, pack_units, supplier_code)
      values (v_company, p_supplier_id, (v_item->>'product_id')::uuid, coalesce((v_item->>'pack_units')::numeric, 1), nullif(btrim(coalesce(v_item->>'supplier_code', '')), ''))
      on conflict (supplier_id, product_id) do update
        set pack_units = coalesce((v_item->>'pack_units')::numeric, public.supplier_products.pack_units),
            supplier_code = case when v_item ? 'supplier_code' then excluded.supplier_code else public.supplier_products.supplier_code end;
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.save_supplier_products(uuid, jsonb) from public, anon;
grant execute on function public.save_supplier_products(uuid, jsonb) to authenticated;

-- Cada cuántos días se le pide y cuánto tarda en entregar (null = no se sabe).
create or replace function public.set_supplier_ordering(p_supplier_id uuid, p_order_every_days integer, p_lead_days integer)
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
  if p_order_every_days is not null and (p_order_every_days < 1 or p_order_every_days > 90) then raise exception 'Cada cuántos días: de 1 a 90'; end if;
  if p_lead_days is not null and (p_lead_days < 0 or p_lead_days > 60) then raise exception 'Días de entrega: de 0 a 60'; end if;
  update public.suppliers set order_every_days = p_order_every_days, lead_days = p_lead_days where id = p_supplier_id and company_id = v_company;
  if not found then raise exception 'Proveedor inválido'; end if;
end;
$$;
revoke all on function public.set_supplier_ordering(uuid, integer, integer) from public, anon;
grant execute on function public.set_supplier_ordering(uuid, integer, integer) to authenticated;

-- El pedido sugerido de un proveedor para una sucursal: los datos por producto (la cuenta la hace la pantalla, igual
-- que antes, para poder mostrar el porqué). Período de ventas: los últimos p_sales_days días completos más hoy.
create or replace function public.purchase_suggestion(p_branch_id uuid, p_supplier_id uuid, p_sales_days integer default 28)
returns table (product_id uuid, stock numeric, sold_qty numeric, sold_last7 numeric, pending_qty numeric, last_cost numeric, pack_units numeric, supplier_code text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c record;
  v_from timestamptz;
  v_from7 timestamptz;
begin
  select * into c from public.purchase_order_caller(p_branch_id);
  if not exists (select 1 from public.suppliers where id = p_supplier_id and company_id = c.company_id) then raise exception 'Proveedor inválido'; end if;
  if p_sales_days is null or p_sales_days < 7 or p_sales_days > 120 then raise exception 'Período de ventas: de 7 a 120 días'; end if;
  v_from := ((public.today_ar() - p_sales_days)::timestamp at time zone 'America/Argentina/Buenos_Aires');
  v_from7 := ((public.today_ar() - 7)::timestamp at time zone 'America/Argentina/Buenos_Aires');

  return query
  with prods as (
    select sp.product_id, sp.pack_units, sp.supplier_code
    from public.supplier_products sp
    join public.products p on p.id = sp.product_id and p.active
    where sp.supplier_id = p_supplier_id and sp.company_id = c.company_id
  ),
  sold as (
    select si.product_id,
      sum(si.quantity) as qty,
      sum(si.quantity) filter (where s.created_at >= v_from7) as qty7
    from public.pos_sale_items si
    join public.pos_sales s on s.id = si.sale_id
    where s.company_id = c.company_id and s.branch_id = p_branch_id and s.voided_at is null and s.created_at >= v_from
      and si.product_id in (select prods.product_id from prods)
    group by si.product_id
  ),
  pending as (
    select oi.product_id, sum(greatest(oi.quantity - oi.received_qty, 0)) as qty
    from public.purchase_order_items oi
    join public.purchase_orders o on o.id = oi.order_id
    where o.company_id = c.company_id and o.branch_id = p_branch_id and o.status in ('abierta', 'parcial')
      and oi.product_id in (select prods.product_id from prods)
    group by oi.product_id
  ),
  last_cost as (
    select distinct on (pi.product_id) pi.product_id, pi.unit_price
    from public.purchase_items pi
    join public.purchases pu on pu.id = pi.purchase_id
    where pu.company_id = c.company_id and pu.supplier_id = p_supplier_id and pu.status = 'active' and pi.unit_price > 0
      and pi.product_id in (select prods.product_id from prods)
    order by pi.product_id, pu.purchase_date desc, pu.created_at desc
  )
  select pr.product_id,
    coalesce((select cs.quantity from public.current_stock cs where cs.company_id = c.company_id and cs.branch_id = p_branch_id and cs.product_id = pr.product_id), 0)::numeric,
    coalesce(so.qty, 0)::numeric, coalesce(so.qty7, 0)::numeric, coalesce(pe.qty, 0)::numeric,
    lc.unit_price::numeric, pr.pack_units::numeric, pr.supplier_code
  from prods pr
  left join sold so on so.product_id = pr.product_id
  left join pending pe on pe.product_id = pr.product_id
  left join last_cost lc on lc.product_id = pr.product_id;
end;
$$;
revoke all on function public.purchase_suggestion(uuid, uuid, integer) from public, anon;
grant execute on function public.purchase_suggestion(uuid, uuid, integer) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('263_super_compras_finas') on conflict do nothing;
