-- 267: Tienda online, rediseño estilo súper grande (pedido del dueño 01/12/2026: "como las páginas de los súper").
--
-- 1) Banner de la tienda: un título y un texto que el súper cambia (ej. "Ofertas de la semana" / "Envío gratis desde
--    $30.000"). Sin banner, la tienda arma uno con el envío y el retiro.
-- 2) La tienda pública muestra las OFERTAS: store_public devuelve también las promociones que valen hoy en la sucursal de
--    la tienda (255), ya filtradas por fecha, día y sucursal. Se ven como etiqueta en cada producto ("2x1", "−20 %") y en
--    una sección "Ofertas". El descuento lo aplica la Caja al cobrar el pedido, como siempre.

alter table public.online_stores add column if not exists banner_title text check (banner_title is null or length(banner_title) <= 60);
alter table public.online_stores add column if not exists banner_text text check (banner_text is null or length(banner_text) <= 140);

create or replace function public.save_online_store_banner(p_title text, p_text text)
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
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if length(btrim(coalesce(p_title, ''))) > 60 then raise exception 'El título del banner: hasta 60 letras'; end if;
  if length(btrim(coalesce(p_text, ''))) > 140 then raise exception 'El texto del banner: hasta 140 letras'; end if;
  update public.online_stores set banner_title = nullif(btrim(coalesce(p_title, '')), ''), banner_text = nullif(btrim(coalesce(p_text, '')), ''),
    updated_by = auth.uid(), updated_at = now()
  where company_id = v_company;
  if not found then raise exception 'Primero guardá la tienda'; end if;
end;
$$;
revoke all on function public.save_online_store_banner(text, text) from public, anon;
grant execute on function public.save_online_store_banner(text, text) to authenticated;

create or replace function public.store_public(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store public.online_stores%rowtype;
  v_products jsonb;
  v_categories jsonb;
  v_promos jsonb;
begin
  select * into v_store from public.online_stores where slug = lower(btrim(coalesce(p_slug, ''))) and active;
  if v_store.company_id is null then return jsonb_build_object('ok', false); end if;
  if not exists (select 1 from public.companies where id = v_store.company_id and active) then return jsonb_build_object('ok', false); end if;

  -- El stock sale directo de los movimientos: la vista current_stock filtra por la empresa del usuario, y acá no hay usuario.
  with stock as (
    select m.product_id, sum(m.quantity) as qty from public.inventory_movements m
    where m.company_id = v_store.company_id and m.branch_id = v_store.branch_id
    group by m.product_id
  ),
  prods as (
    select p.id, p.name, p.unit, p.price_retail, p.category_id, coalesce(st.qty, 0) as stock
    from public.products p
    left join stock st on st.product_id = p.id
    where p.company_id = v_store.company_id and p.active and p.sell_online and p.price_retail > 0
      and (p.branch_id is null or p.branch_id = v_store.branch_id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'unit', unit, 'price', price_retail, 'category_id', category_id, 'in_stock', stock > 0) order by name), '[]'::jsonb)
  into v_products
  from prods where stock > 0 or not v_store.hide_out_of_stock;

  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.sort_order, c.name), '[]'::jsonb)
  into v_categories
  from public.product_categories c
  where c.company_id = v_store.company_id
    and exists (select 1 from jsonb_array_elements(v_products) x where x->>'category_id' = c.id::text);

  -- Ofertas que valen HOY en la sucursal de la tienda (las de medio de pago, con el nombre de la cuenta). Ya filtradas por
  -- día, fecha y sucursal: la tienda solo elige cuál le toca a cada producto (promoForProduct).
  select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.name, 'kind', pr.kind, 'n', pr.n, 'm', pr.m, 'pct', pr.pct,
      'min_qty', pr.min_qty, 'price', pr.price, 'cap', pr.cap, 'product_ids', pr.product_ids, 'category_ids', pr.category_ids,
      'account_name', (select t.name from public.treasury_accounts t where t.id = pr.account_id)) order by pr.created_at), '[]'::jsonb)
  into v_promos
  from public.promotions pr
  where pr.company_id = v_store.company_id and pr.active
    and (pr.starts_on is null or pr.starts_on <= public.today_ar())
    and (pr.ends_on is null or pr.ends_on >= public.today_ar())
    and (cardinality(pr.weekdays) = 0 or extract(isodow from public.today_ar())::smallint = any(pr.weekdays))
    and (cardinality(pr.branch_ids) = 0 or v_store.branch_id = any(pr.branch_ids));

  return jsonb_build_object('ok', true,
    'store', jsonb_build_object('slug', v_store.slug, 'name', v_store.name, 'pickup', v_store.pickup, 'delivery', v_store.delivery,
      'delivery_fee', v_store.delivery_fee, 'free_delivery_from', v_store.free_delivery_from, 'min_order', v_store.min_order,
      'delivery_zones', v_store.delivery_zones, 'hours', v_store.hours, 'whatsapp', v_store.whatsapp, 'message', v_store.message,
      'branch', (select b.name from public.branches b where b.id = v_store.branch_id),
      'banner_title', v_store.banner_title, 'banner_text', v_store.banner_text),
    'categories', v_categories, 'products', v_products, 'promotions', v_promos);
end;
$$;
revoke all on function public.store_public(text) from public;
grant execute on function public.store_public(text) to anon, authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('267_super_tienda_ofertas') on conflict do nothing;
