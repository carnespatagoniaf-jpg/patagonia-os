-- 268: Fotos de los productos y, en la tienda online, medio de pago y franja horaria (pedidos del dueño 01/12/2026).
--
-- Pago y entrega: el súper elige qué medios acepta (efectivo, transferencia, tarjeta con posnet al recibir, Mercado Pago);
-- el cliente elige uno y, en efectivo, con cuánto paga (para llevar el vuelto). También elige la fecha con calendario
-- (de hoy a 7 días) y la franja (mañana o tarde). Todo queda en el pedido y en su nota. El pago sigue siendo al recibir.
--
-- products.image_url: la dirección de la foto. Dos formas de cargarla:
--   * Subirla: el navegador la achica (600 px) y la guarda en el bucket público 'product-images', en la carpeta de la
--     empresa (<empresa>/<producto>-<hora>.jpg). Público porque la tienda la muestra sin usuario; solo el dueño, un
--     administrador o el encargado suben o borran, y solo en la carpeta de su empresa.
--   * Automática por código de barras: la pantalla busca cada EAN en Open Food Facts (base pública y libre de productos,
--     fotos con licencia CC BY-SA: la tienda dice de dónde salen) y guarda la dirección de la foto.
-- La tienda (store_public) devuelve la foto de cada producto.

alter table public.products add column if not exists image_url text
  check (image_url is null or (length(image_url) <= 500 and image_url ~ '^https://'));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- La primera carpeta del archivo es el id de la empresa. Leer es público (bucket público); escribir, solo la empresa.
drop policy if exists product_images_insert on storage.objects;
create policy product_images_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = public.current_company_id()::text
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role in ('owner', 'admin', 'manager'))
  );
drop policy if exists product_images_update on storage.objects;
create policy product_images_update on storage.objects for update to authenticated
  using (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = public.current_company_id()::text
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role in ('owner', 'admin', 'manager'))
  );
drop policy if exists product_images_delete on storage.objects;
create policy product_images_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = public.current_company_id()::text
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role in ('owner', 'admin', 'manager'))
  );

-- Guardar fotos: [{product_id, url}] (url null = sacar la foto). Dueño, administrador o encargado.
create or replace function public.set_product_images(p_items jsonb)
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
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 1000 then
    raise exception 'Fotos inválidas';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) i
             where nullif(i->>'url', '') is not null and (length(i->>'url') > 500 or (i->>'url') !~ '^https://')) then
    raise exception 'La dirección de la foto tiene que empezar con https://';
  end if;
  update public.products p set image_url = nullif(i.value->>'url', '')
  from jsonb_array_elements(p_items) i
  where p.id = (i.value->>'product_id')::uuid and p.company_id = v_company;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.set_product_images(jsonb) from public, anon;
grant execute on function public.set_product_images(jsonb) to authenticated;

-- Pago y franja en la tienda online -----------------------------------------------------------------------------------
alter table public.online_stores add column if not exists payment_methods text[] not null default array['efectivo', 'transferencia', 'tarjeta', 'mercadopago']
  check (cardinality(payment_methods) > 0 and payment_methods <@ array['efectivo', 'transferencia', 'tarjeta', 'mercadopago']);
alter table public.customer_orders add column if not exists payment_method text
  check (payment_method is null or payment_method in ('efectivo', 'transferencia', 'tarjeta', 'mercadopago'));
alter table public.customer_orders add column if not exists delivery_slot text check (delivery_slot is null or delivery_slot in ('manana', 'tarde'));
alter table public.customer_orders add column if not exists cash_with numeric(12,2) check (cash_with is null or cash_with > 0);

create or replace function public.save_online_store_payments(p_methods text[])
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
  if p_methods is null or cardinality(p_methods) = 0 then raise exception 'Elegí al menos un medio de pago'; end if;
  if not (p_methods <@ array['efectivo', 'transferencia', 'tarjeta', 'mercadopago']) then raise exception 'Medio de pago inválido'; end if;
  update public.online_stores set payment_methods = (select array_agg(distinct m) from unnest(p_methods) m), updated_by = auth.uid(), updated_at = now()
  where company_id = v_company;
  if not found then raise exception 'Primero guardá la tienda'; end if;
end;
$$;
revoke all on function public.save_online_store_payments(text[]) from public, anon;
grant execute on function public.save_online_store_payments(text[]) to authenticated;

-- Pública: hacer el pedido (268: + pago, efectivo con cuánto, franja). p_order: {name, phone, delivery: 'retiro'|'envio', address?,
-- day?: 'AAAA-MM-DD', slot?: 'manana'|'tarde', payment: 'efectivo'|'transferencia'|'tarjeta'|'mercadopago', cash_with?, notes?,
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
  v_payment text := coalesce(p_order->>'payment', '');
  v_slot text := nullif(p_order->>'slot', '');
  v_cash_with numeric;
  v_pay_text text;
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
  -- Sin medio de pago (una tienda abierta antes de la 268): se toma igual, "paga al recibir".
  if v_payment <> '' and not (v_payment = any(v_store.payment_methods)) then return jsonb_build_object('ok', false, 'error', 'Elegí cómo vas a pagar.'); end if;
  if v_slot is not null and v_slot not in ('manana', 'tarde') then return jsonb_build_object('ok', false, 'error', 'Franja horaria inválida.'); end if;
  begin
    v_cash_with := nullif(p_order->>'cash_with', '')::numeric;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Revisá con cuánto pagás.');
  end;
  if v_cash_with is not null and (v_cash_with <= 0 or v_cash_with > 10000000) then return jsonb_build_object('ok', false, 'error', 'Revisá con cuánto pagás.'); end if;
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
  v_pay_text := case v_payment
    when 'efectivo' then 'Paga en efectivo' || case when v_cash_with is not null and v_cash_with > v_total
      then ' con $' || replace(to_char(v_cash_with, 'FM999,999,990'), ',', '.') || ' (vuelto $' || replace(to_char(v_cash_with - v_total, 'FM999,999,990'), ',', '.') || ' aprox.)' else '' end
    when 'transferencia' then 'Paga con transferencia'
    when 'tarjeta' then 'Paga con tarjeta (llevar posnet)'
    when 'mercadopago' then 'Paga con Mercado Pago'
    else 'Paga al recibir' end;

  -- Código para el cliente (corto, único en la empresa).
  for i in 1..10 loop
    v_code := upper(substr(md5(v_id::text || i::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from public.customer_orders where company_id = v_store.company_id and public_code = v_code);
  end loop;

  v_full_notes := left(concat_ws(' · ', 'Tienda online ' || v_code,
    case when v_delivery = 'envio' then 'ENVÍO a ' || v_address || case when v_fee > 0 then ' (envío $' || replace(to_char(v_fee, 'FM999,999,990'), ',', '.') || ')' else ' (envío gratis)' end else 'Retira en el local' end,
    case v_slot when 'manana' then 'Por la mañana' when 'tarde' then 'Por la tarde' end,
    v_pay_text, v_notes), 300);

  insert into public.customer_orders (id, company_id, branch_id, customer_name, customer_phone, pickup_date, notes, total, deposit, status,
    source, delivery, delivery_address, delivery_fee, public_code, payment_method, delivery_slot, cash_with)
  values (v_id, v_store.company_id, v_store.branch_id, v_name, v_phone, v_day, v_full_notes, v_total, 0, 'pendiente',
    'online', v_delivery, case when v_delivery = 'envio' then v_address end, v_fee, v_code, nullif(v_payment, ''), v_slot, v_cash_with);
  insert into public.customer_order_items (company_id, order_id, product_id, quantity, unit, position)
  select v_store.company_id, v_id, p.id, round((i.value->>'quantity')::numeric, 3), p.unit, i.ordinality::integer
  from jsonb_array_elements(v_items) with ordinality i
  join public.products p on p.id = (i.value->>'product_id')::uuid;

  return jsonb_build_object('ok', true, 'code', v_code, 'subtotal', v_subtotal, 'delivery_fee', v_fee, 'total', v_total, 'day', v_day);
end;
$$;
revoke all on function public.store_place_order(text, jsonb) from public;
grant execute on function public.store_place_order(text, jsonb) to anon, authenticated;

-- Las fotos de la empresa (la app no lee products directo, 051).
create or replace function public.product_images()
returns table (product_id uuid, image_url text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.image_url from public.products p
  where p.company_id = public.current_company_id() and p.image_url is not null;
$$;
revoke all on function public.product_images() from public, anon;
grant execute on function public.product_images() to authenticated;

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
      'banner_title', v_store.banner_title, 'banner_text', v_store.banner_text, 'payment_methods', to_jsonb(v_store.payment_methods)),
    'categories', v_categories, 'products', v_products, 'promotions', v_promos);
end;
$$;
revoke all on function public.store_public(text) from public;
grant execute on function public.store_public(text) to anon, authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('268_fotos_productos') on conflict do nothing;
