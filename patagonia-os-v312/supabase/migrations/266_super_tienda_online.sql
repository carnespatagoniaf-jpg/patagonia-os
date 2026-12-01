-- 266: Tienda online, etapa 1 (Supermercado, pedido del dueño 01/12/2026: "la creamos nosotros").
--
-- Cada súper tiene su tienda con un link propio (/tienda/<link>), armada sola con su catálogo: los productos marcados
-- "se vende online" (products.sell_online), con el precio de siempre y si hay stock en la sucursal que recibe los
-- pedidos. El cliente arma el carrito sin usuario ni contraseña, elige retiro o envío y paga al recibir. El pedido
-- entra a Pedidos (customer_orders, 187/196) de esa sucursal: lo arman y se cobra en la Caja como cualquier pedido
-- (ahí se pesa lo que va por kilo y se cobra lo real).
--
-- Seguridad: la tienda pública solo usa dos funciones (store_public, store_place_order), habilitadas para anon. El total
-- lo calcula la base con los precios de la base (nunca los del navegador), y hay topes contra el spam (por teléfono y
-- por tienda, por hora). Ninguna tabla queda abierta a anon.

-- Configuración --------------------------------------------------------------------------------------------------------
create table if not exists public.online_stores (
  company_id uuid primary key references public.companies(id),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  name text not null check (length(btrim(name)) between 1 and 80),
  active boolean not null default false,
  branch_id uuid not null references public.branches(id),
  pickup boolean not null default true,
  delivery boolean not null default false,
  delivery_fee numeric(12,2) not null default 0 check (delivery_fee >= 0),
  free_delivery_from numeric(12,2) check (free_delivery_from is null or free_delivery_from > 0),
  min_order numeric(12,2) not null default 0 check (min_order >= 0),
  delivery_zones text check (delivery_zones is null or length(delivery_zones) <= 300),
  hours text check (hours is null or length(hours) <= 200),
  whatsapp text check (whatsapp is null or whatsapp ~ '^[0-9]{8,15}$'),
  message text check (message is null or length(message) <= 300),
  hide_out_of_stock boolean not null default true,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  check (pickup or delivery)
);
alter table public.online_stores enable row level security;
revoke all on public.online_stores from anon, authenticated;
grant select on public.online_stores to authenticated;
drop policy if exists online_stores_company_read on public.online_stores;
create policy online_stores_company_read on public.online_stores for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.online_stores;
create trigger zz_accountant_readonly before insert or update or delete on public.online_stores for each statement execute function public.accountant_readonly_guard();

alter table public.products add column if not exists sell_online boolean not null default false;
create index if not exists products_sell_online on public.products (company_id) where sell_online;

-- Pedidos que vienen de la tienda.
alter table public.customer_orders add column if not exists source text not null default 'local' check (source in ('local', 'online'));
alter table public.customer_orders add column if not exists delivery text check (delivery is null or delivery in ('retiro', 'envio'));
alter table public.customer_orders add column if not exists delivery_address text check (delivery_address is null or length(delivery_address) <= 200);
alter table public.customer_orders add column if not exists delivery_fee numeric(12,2) check (delivery_fee is null or delivery_fee >= 0);
alter table public.customer_orders add column if not exists public_code text;
create unique index if not exists customer_orders_public_code on public.customer_orders (company_id, public_code) where public_code is not null;
create index if not exists customer_orders_online_recent on public.customer_orders (company_id, created_at desc) where source = 'online';

-- Guardar la configuración (dueño o administrador). Al activarla, la empresa queda con la pantalla Pedidos (los pedidos
-- de la tienda caen ahí) y el dueño/administrador también los ve (pedidos_tienda).
create or replace function public.save_online_store(
  p_slug text, p_name text, p_active boolean, p_branch_id uuid, p_pickup boolean, p_delivery boolean,
  p_delivery_fee numeric, p_free_delivery_from numeric, p_min_order numeric, p_delivery_zones text,
  p_hours text, p_whatsapp text, p_message text, p_hide_out_of_stock boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_whatsapp text := nullif(regexp_replace(coalesce(p_whatsapp, ''), '\D', '', 'g'), '');
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if not exists (select 1 from public.companies where id = v_company and 'sistema_supermercado' = any(features)) then
    raise exception 'La tienda online es del Sistema Supermercado';
  end if;
  if v_slug !~ '^[a-z0-9][a-z0-9-]{2,39}$' then raise exception 'El link: de 3 a 40 letras minúsculas, números o guiones (ej. super-centro)'; end if;
  if v_slug in ('admin', 'api', 'tienda', 'login', 'app', 'www', 'patagonia') then raise exception 'Ese link está reservado: elegí otro'; end if;
  if exists (select 1 from public.online_stores where slug = v_slug and company_id <> v_company) then raise exception 'Ese link ya lo usa otro negocio: elegí otro'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company and active) then raise exception 'Sucursal inválida'; end if;
  if not coalesce(p_pickup, false) and not coalesce(p_delivery, false) then raise exception 'Elegí retiro, envío o los dos'; end if;

  insert into public.online_stores (company_id, slug, name, active, branch_id, pickup, delivery, delivery_fee, free_delivery_from, min_order,
    delivery_zones, hours, whatsapp, message, hide_out_of_stock, updated_by, updated_at)
  values (v_company, v_slug, btrim(p_name), coalesce(p_active, false), p_branch_id, coalesce(p_pickup, false), coalesce(p_delivery, false),
    round(greatest(coalesce(p_delivery_fee, 0), 0), 2), nullif(round(coalesce(p_free_delivery_from, 0), 2), 0), round(greatest(coalesce(p_min_order, 0), 0), 2),
    nullif(btrim(coalesce(p_delivery_zones, '')), ''), nullif(btrim(coalesce(p_hours, '')), ''), v_whatsapp, nullif(btrim(coalesce(p_message, '')), ''),
    coalesce(p_hide_out_of_stock, true), auth.uid(), now())
  on conflict (company_id) do update set slug = excluded.slug, name = excluded.name, active = excluded.active, branch_id = excluded.branch_id,
    pickup = excluded.pickup, delivery = excluded.delivery, delivery_fee = excluded.delivery_fee, free_delivery_from = excluded.free_delivery_from,
    min_order = excluded.min_order, delivery_zones = excluded.delivery_zones, hours = excluded.hours, whatsapp = excluded.whatsapp,
    message = excluded.message, hide_out_of_stock = excluded.hide_out_of_stock, updated_by = excluded.updated_by, updated_at = now();

  if coalesce(p_active, false) then
    update public.companies
    set features = (select array_agg(distinct f) from unnest(coalesce(features, '{}') || array['pedidos', 'pedidos_tienda']) f)
    where id = v_company and not (features @> array['pedidos', 'pedidos_tienda']);
  end if;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, auth.uid(), 'online_store.save', 'company', v_company::text, jsonb_build_object('slug', v_slug, 'active', coalesce(p_active, false)));
end;
$$;
revoke all on function public.save_online_store(text, text, boolean, uuid, boolean, boolean, numeric, numeric, numeric, text, text, text, text, boolean) from public, anon;
grant execute on function public.save_online_store(text, text, boolean, uuid, boolean, boolean, numeric, numeric, numeric, text, text, text, text, boolean) to authenticated;

-- Marcar productos para la tienda: por lista de productos o por rubro (p_category_id; null con p_all = todos).
create or replace function public.set_products_online(p_product_ids uuid[], p_category_id uuid, p_all boolean, p_on boolean)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_n integer;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  update public.products set sell_online = coalesce(p_on, false)
  where company_id = v_company and sell_online is distinct from coalesce(p_on, false)
    and (
      (p_product_ids is not null and id = any(p_product_ids))
      or (p_category_id is not null and category_id = p_category_id)
      or coalesce(p_all, false)
    );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.set_products_online(uuid[], uuid, boolean, boolean) from public, anon;
grant execute on function public.set_products_online(uuid[], uuid, boolean, boolean) to authenticated;

-- Qué productos están en la tienda (la app no lee products directo, 051).
create or replace function public.online_product_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select p.id from public.products p
  where p.company_id = public.current_company_id() and p.sell_online
    and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active and pr.role in ('owner', 'admin', 'manager'));
$$;
revoke all on function public.online_product_ids() from public, anon;
grant execute on function public.online_product_ids() to authenticated;

-- Pública: la tienda (solo si está activa). Productos: los marcados, activos y no de otro local, con su precio y si hay
-- stock en la sucursal de la tienda (sin stock: no aparece, o aparece "sin stock" si la tienda lo elige).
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

  return jsonb_build_object('ok', true,
    'store', jsonb_build_object('slug', v_store.slug, 'name', v_store.name, 'pickup', v_store.pickup, 'delivery', v_store.delivery,
      'delivery_fee', v_store.delivery_fee, 'free_delivery_from', v_store.free_delivery_from, 'min_order', v_store.min_order,
      'delivery_zones', v_store.delivery_zones, 'hours', v_store.hours, 'whatsapp', v_store.whatsapp, 'message', v_store.message,
      'branch', (select b.name from public.branches b where b.id = v_store.branch_id)),
    'categories', v_categories, 'products', v_products);
end;
$$;
revoke all on function public.store_public(text) from public;
grant execute on function public.store_public(text) to anon, authenticated;

-- Pública: hacer el pedido. p_order: {name, phone, delivery: 'retiro'|'envio', address?, day?: 'AAAA-MM-DD', notes?,
-- items: [{product_id, quantity}], website?: '' (campo trampa: un robot lo completa)}. {ok, code, total} o {ok:false, error}.
create or replace function public.store_place_order(p_slug text, p_order jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store public.online_stores%rowtype;
  v_name text := nullif(btrim(regexp_replace(coalesce(p_order->>'name', ''), '\s+', ' ', 'g')), '');
  v_phone text := regexp_replace(coalesce(p_order->>'phone', ''), '\D', '', 'g');
  v_delivery text := coalesce(p_order->>'delivery', '');
  v_address text := nullif(btrim(coalesce(p_order->>'address', '')), '');
  v_notes text := nullif(btrim(coalesce(p_order->>'notes', '')), '');
  v_day date;
  v_items jsonb := p_order->'items';
  v_subtotal numeric := 0;
  v_fee numeric := 0;
  v_total numeric;
  v_id uuid := gen_random_uuid();
  v_code text;
  v_bad record;
  v_full_notes text;
begin
  select * into v_store from public.online_stores where slug = lower(btrim(coalesce(p_slug, ''))) and active;
  if v_store.company_id is null or not exists (select 1 from public.companies where id = v_store.company_id and active) then
    return jsonb_build_object('ok', false, 'error', 'Esta tienda no está tomando pedidos.');
  end if;
  -- Campo trampa: las personas no lo ven; un robot lo completa.
  if coalesce(p_order->>'website', '') <> '' then return jsonb_build_object('ok', false, 'error', 'No se pudo tomar el pedido.'); end if;
  if v_name is null or length(v_name) > 80 then return jsonb_build_object('ok', false, 'error', 'Poné tu nombre.'); end if;
  if length(v_phone) < 8 or length(v_phone) > 15 then return jsonb_build_object('ok', false, 'error', 'Poné un teléfono válido (con característica).'); end if;
  if v_delivery not in ('retiro', 'envio') or (v_delivery = 'retiro' and not v_store.pickup) or (v_delivery = 'envio' and not v_store.delivery) then
    return jsonb_build_object('ok', false, 'error', 'Elegí cómo lo recibís.');
  end if;
  if v_delivery = 'envio' and (v_address is null or length(v_address) < 5 or length(v_address) > 200) then
    return jsonb_build_object('ok', false, 'error', 'Poné la dirección de entrega.');
  end if;
  if v_notes is not null and length(v_notes) > 200 then v_notes := left(v_notes, 200); end if;
  begin
    v_day := coalesce(nullif(p_order->>'day', '')::date, public.today_ar());
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Día inválido.');
  end;
  if v_day < public.today_ar() or v_day > public.today_ar() + 7 then return jsonb_build_object('ok', false, 'error', 'Elegí un día de hoy a 7 días.'); end if;
  if v_items is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then return jsonb_build_object('ok', false, 'error', 'El carrito está vacío.'); end if;
  if jsonb_array_length(v_items) > 150 then return jsonb_build_object('ok', false, 'error', 'Hasta 150 productos distintos por pedido.'); end if;

  -- Topes contra el spam: 3 pedidos por teléfono por hora y 300 por tienda por hora.
  if (select count(*) from public.customer_orders where company_id = v_store.company_id and source = 'online'
        and customer_phone = v_phone and created_at > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('ok', false, 'error', 'Ya hiciste varios pedidos en la última hora. Si necesitás cambiar algo, escribile al negocio.');
  end if;
  if (select count(*) from public.customer_orders where company_id = v_store.company_id and source = 'online' and created_at > now() - interval '1 hour') >= 300 then
    return jsonb_build_object('ok', false, 'error', 'La tienda tiene muchos pedidos en este momento. Probá en un rato.');
  end if;

  -- Cada producto: de la tienda, activo, cantidad válida (por kilo de a 0,1; por unidad enteros) y no repetido.
  select x.pid, p.name into v_bad
  from (select (i->>'product_id')::uuid as pid, (i->>'quantity')::numeric as qty from jsonb_array_elements(v_items) i) x
  left join public.products p on p.id = x.pid and p.company_id = v_store.company_id and p.active and p.sell_online and p.price_retail > 0
    and (p.branch_id is null or p.branch_id = v_store.branch_id)
  where p.id is null or x.qty is null or x.qty <= 0 or x.qty > 100
     or (p.unit <> 'kg' and x.qty <> trunc(x.qty)) or (p.unit = 'kg' and x.qty * 10 <> trunc(x.qty * 10))
  limit 1;
  if found then return jsonb_build_object('ok', false, 'error', coalesce('Revisá la cantidad de ' || v_bad.name || '.', 'Hay un producto que ya no está en la tienda: actualizá la página.')); end if;
  if (select count(distinct i->>'product_id') from jsonb_array_elements(v_items) i) <> jsonb_array_length(v_items) then
    return jsonb_build_object('ok', false, 'error', 'Hay un producto repetido en el carrito.');
  end if;

  select coalesce(sum(round(p.price_retail * (i->>'quantity')::numeric, 2)), 0) into v_subtotal
  from jsonb_array_elements(v_items) i join public.products p on p.id = (i->>'product_id')::uuid;
  if v_subtotal < v_store.min_order then
    return jsonb_build_object('ok', false, 'error', 'La compra mínima es $' || replace(to_char(v_store.min_order, 'FM999,999,990'), ',', '.') || '.');
  end if;
  if v_delivery = 'envio' and not (v_store.free_delivery_from is not null and v_subtotal >= v_store.free_delivery_from) then v_fee := v_store.delivery_fee; end if;
  v_total := round(v_subtotal + v_fee);

  -- Código para el cliente (corto, único en la empresa).
  for i in 1..10 loop
    v_code := upper(substr(md5(v_id::text || i::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from public.customer_orders where company_id = v_store.company_id and public_code = v_code);
  end loop;

  v_full_notes := left(concat_ws(' · ', 'Tienda online ' || v_code,
    case when v_delivery = 'envio' then 'ENVÍO a ' || v_address || case when v_fee > 0 then ' (envío $' || replace(to_char(v_fee, 'FM999,999,990'), ',', '.') || ')' else ' (envío gratis)' end else 'Retira en el local' end,
    'Paga al recibir', v_notes), 300);

  insert into public.customer_orders (id, company_id, branch_id, customer_name, customer_phone, pickup_date, notes, total, deposit, status,
    source, delivery, delivery_address, delivery_fee, public_code)
  values (v_id, v_store.company_id, v_store.branch_id, v_name, v_phone, v_day, v_full_notes, v_total, 0, 'pendiente',
    'online', v_delivery, case when v_delivery = 'envio' then v_address end, v_fee, v_code);
  insert into public.customer_order_items (company_id, order_id, product_id, quantity, unit, position)
  select v_store.company_id, v_id, p.id, round((i.value->>'quantity')::numeric, 3), p.unit, i.ordinality::integer
  from jsonb_array_elements(v_items) with ordinality i
  join public.products p on p.id = (i.value->>'product_id')::uuid;

  return jsonb_build_object('ok', true, 'code', v_code, 'subtotal', v_subtotal, 'delivery_fee', v_fee, 'total', v_total, 'day', v_day);
end;
$$;
revoke all on function public.store_place_order(text, jsonb) from public;
grant execute on function public.store_place_order(text, jsonb) to anon, authenticated;

-- Arreglo de la 265: el mensaje de compra mínima del cupón decía "$5,000" (formato inglés) en vez de "$5.000".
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
    return jsonb_build_object('ok', false, 'error', 'Ese cupón vale con compras desde $' || replace(to_char(v_c.min_purchase, 'FM999,999,990'), ',', '.') || '.');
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

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('266_super_tienda_online') on conflict do nothing;
