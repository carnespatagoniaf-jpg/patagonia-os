-- La tienda online lee el stock del saldo guardado (auditoría del 02/12, después de la tanda 2).
--
-- store_public (la página pública de la tienda) sumaba todos los movimientos del local cada vez que alguien la abría.
-- Desde la 272 el saldo de cada producto por local está en stock_balances; acá se lee de ahí. Es la misma función de
-- la 269, sin otro cambio.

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

  -- El stock sale del saldo guardado (stock_balances, 272), no de sumar todos los movimientos. No se usa la vista
  -- current_stock porque filtra por la empresa del usuario, y acá no hay usuario.
  with stock as (
    select b.product_id, b.quantity as qty from public.stock_balances b
    where b.company_id = v_store.company_id and b.branch_id = v_store.branch_id
  ),
  prods as (
    select p.id, p.name, p.unit, p.price_retail, p.category_id, p.image_url, coalesce(st.qty, 0) as stock
    from public.products p
    left join stock st on st.product_id = p.id
    where p.company_id = v_store.company_id and p.active and p.sell_online and p.price_retail > 0
      and (p.branch_id is null or p.branch_id = v_store.branch_id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'unit', unit, 'price', price_retail, 'category_id', category_id, 'in_stock', stock > 0, 'image', image_url) order by name), '[]'::jsonb)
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
      'banner_title', v_store.banner_title, 'banner_text', v_store.banner_text, 'payment_methods', to_jsonb(array(select m from unnest(v_store.payment_methods) m
        where m <> 'online' or public.store_has_mp(v_store.company_id)))),
    'categories', v_categories, 'products', v_products, 'promotions', v_promos);
end;
$$;
revoke all on function public.store_public(text) from public;
grant execute on function public.store_public(text) to anon, authenticated;

insert into public.schema_migrations (version) values ('279_tienda_stock_saldo') on conflict do nothing;
