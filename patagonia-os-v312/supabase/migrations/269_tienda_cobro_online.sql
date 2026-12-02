-- 269: Cobro online con Mercado Pago en la tienda online (pedido del dueño 01/12/2026).
--
-- El súper activa "Pagar online" como un medio de pago más de la tienda. Se cobra con Checkout Pro de Mercado Pago en la
-- cuenta DEL NEGOCIO: la misma clave de acceso que ya usa el posnet integrado (payment_terminal_credentials, cifrada,
-- solo la leen las Edge Functions). Sin la cuenta conectada la opción no se ofrece.
--
-- Cómo funciona:
--   1. El cliente arma el pedido y elige "Pagar online": store_place_order lo guarda con el pago 'pendiente' y el importe a
--      cobrar (el total que vio, con las ofertas; nunca más que el de lista ni menos de la mitad).
--   2. La Edge Function tienda-pago crea el cobro en Mercado Pago y manda al cliente a pagar.
--   3. Cuando Mercado Pago avisa (o el cliente vuelve a la tienda), la función consulta el pago EN Mercado Pago con la clave
--      del negocio (no se cree lo que llega en el aviso) y llama a store_set_online_payment: aprobado → queda como SEÑA del
--      pedido (deposit) y la nota dice "PAGÓ ONLINE". Si al pesar cambia el total, la diferencia se arregla al entregar.
-- Las funciones que tocan el pago solo las llama la Edge Function (service_role).

create or replace function public.store_has_mp(p_company uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.payment_terminal_credentials where company_id = p_company and provider = 'mp_point');
$$;
revoke all on function public.store_has_mp(uuid) from public, anon, authenticated;

-- 'online' como medio de pago más.
do $$
declare r record;
begin
  for r in select conname from pg_constraint
           where conrelid = 'public.online_stores'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%payment_methods%'
  loop
    execute format('alter table public.online_stores drop constraint %I', r.conname);
  end loop;
  for r in select conname from pg_constraint
           where conrelid = 'public.customer_orders'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%payment_method %'
  loop
    execute format('alter table public.customer_orders drop constraint %I', r.conname);
  end loop;
end;
$$;
alter table public.online_stores add constraint online_stores_payment_methods_check
  check (cardinality(payment_methods) > 0 and payment_methods <@ array['efectivo', 'transferencia', 'tarjeta', 'mercadopago', 'online']);
alter table public.customer_orders add constraint customer_orders_payment_method_check
  check (payment_method is null or payment_method in ('efectivo', 'transferencia', 'tarjeta', 'mercadopago', 'online'));

alter table public.customer_orders add column if not exists online_pay_status text
  check (online_pay_status is null or online_pay_status in ('pendiente', 'aprobado', 'rechazado', 'devuelto'));
alter table public.customer_orders add column if not exists online_pay_amount numeric(14, 2) check (online_pay_amount is null or online_pay_amount > 0);
alter table public.customer_orders add column if not exists mp_payment_id text;
alter table public.customer_orders add column if not exists online_paid_at timestamptz;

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
  if not (p_methods <@ array['efectivo', 'transferencia', 'tarjeta', 'mercadopago', 'online']) then raise exception 'Medio de pago inválido'; end if;
  if 'online' = any(p_methods) and not public.store_has_mp(v_company) then
    raise exception 'Para cobrar online, primero conectá la cuenta de Mercado Pago (Caja → Control de caja → Posnet integrado)';
  end if;
  update public.online_stores set payment_methods = (select array_agg(distinct m) from unnest(p_methods) m), updated_by = auth.uid(), updated_at = now()
  where company_id = v_company;
  if not found then raise exception 'Primero guardá la tienda'; end if;
end;
$$;
revoke all on function public.save_online_store_payments(text[]) from public, anon;
grant execute on function public.save_online_store_payments(text[]) to authenticated;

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
  v_expected numeric;
  v_pay_amount numeric;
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
  if v_payment = 'online' and not public.store_has_mp(v_store.company_id) then
    return jsonb_build_object('ok', false, 'error', 'El pago online no está disponible ahora. Elegí otro medio de pago.');
  end if;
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
  -- Pago online: se cobra el total que vio el cliente (con las ofertas), nunca más que el de lista ni menos de la mitad.
  -- Es una seña: si al pesar cambia, la diferencia se arregla al entregar.
  if v_payment = 'online' then
    begin
      v_expected := nullif(p_order->>'expected_total', '')::numeric;
    exception when others then
      v_expected := null;
    end;
    v_pay_amount := round(least(v_total, greatest(ceil(v_total * 0.5), coalesce(v_expected, v_total))));
  end if;
  v_pay_text := case v_payment
    when 'efectivo' then 'Paga en efectivo' || case when v_cash_with is not null and v_cash_with > v_total
      then ' con $' || replace(to_char(v_cash_with, 'FM999,999,990'), ',', '.') || ' (vuelto $' || replace(to_char(v_cash_with - v_total, 'FM999,999,990'), ',', '.') || ' aprox.)' else '' end
    when 'transferencia' then 'Paga con transferencia'
    when 'tarjeta' then 'Paga con tarjeta (llevar posnet)'
    when 'mercadopago' then 'Paga con Mercado Pago'
    when 'online' then 'PAGO ONLINE pendiente ($' || replace(to_char(v_pay_amount, 'FM999,999,990'), ',', '.') || ')'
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
    source, delivery, delivery_address, delivery_fee, public_code, payment_method, delivery_slot, cash_with, online_pay_status, online_pay_amount)
  values (v_id, v_store.company_id, v_store.branch_id, v_name, v_phone, v_day, v_full_notes, v_total, 0, 'pendiente',
    'online', v_delivery, case when v_delivery = 'envio' then v_address end, v_fee, v_code, nullif(v_payment, ''), v_slot, v_cash_with,
    case when v_payment = 'online' then 'pendiente' end, v_pay_amount);
  insert into public.customer_order_items (company_id, order_id, product_id, quantity, unit, position)
  select v_store.company_id, v_id, p.id, round((i.value->>'quantity')::numeric, 3), p.unit, i.ordinality::integer
  from jsonb_array_elements(v_items) with ordinality i
  join public.products p on p.id = (i.value->>'product_id')::uuid;

  return jsonb_build_object('ok', true, 'code', v_code, 'subtotal', v_subtotal, 'delivery_fee', v_fee, 'total', v_total, 'day', v_day, 'pay_amount', v_pay_amount);
end;
$$;
revoke all on function public.store_place_order(text, jsonb) from public;
grant execute on function public.store_place_order(text, jsonb) to anon, authenticated;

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
      'banner_title', v_store.banner_title, 'banner_text', v_store.banner_text, 'payment_methods', to_jsonb(array(select m from unnest(v_store.payment_methods) m
        where m <> 'online' or public.store_has_mp(v_store.company_id)))),
    'categories', v_categories, 'products', v_products, 'promotions', v_promos);
end;
$$;
revoke all on function public.store_public(text) from public;
grant execute on function public.store_public(text) to anon, authenticated;

-- Para la Edge Function: el pedido a cobrar (por tienda + código del cliente).
create or replace function public.store_order_for_payment(p_slug text, p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store public.online_stores%rowtype;
  v_order public.customer_orders%rowtype;
begin
  select * into v_store from public.online_stores where slug = lower(btrim(coalesce(p_slug, '')));
  if v_store.company_id is null then return jsonb_build_object('ok', false, 'error', 'No existe la tienda.'); end if;
  select * into v_order from public.customer_orders
  where company_id = v_store.company_id and public_code = upper(btrim(coalesce(p_code, ''))) and source = 'online';
  if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'No encontramos el pedido.'); end if;
  return jsonb_build_object('ok', true, 'order_id', v_order.id, 'company_id', v_order.company_id, 'store_name', v_store.name,
    'store_active', v_store.active, 'code', v_order.public_code, 'status', v_order.status, 'payment_method', v_order.payment_method,
    'pay_status', v_order.online_pay_status, 'pay_amount', v_order.online_pay_amount, 'customer_name', v_order.customer_name,
    'created_at', v_order.created_at);
end;
$$;
revoke all on function public.store_order_for_payment(text, text) from public, anon, authenticated;
grant execute on function public.store_order_for_payment(text, text) to service_role;

-- Para la Edge Function: lo que dice Mercado Pago del pago de un pedido. p_status: el estado de Mercado Pago
-- (approved, rejected, cancelled, refunded, charged_back, pending, in_process…). Devuelve el estado que quedó.
create or replace function public.store_set_online_payment(p_order_id uuid, p_payment_id text, p_status text, p_amount numeric)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.customer_orders%rowtype;
  v_new text;
  v_money text;
begin
  select * into v_order from public.customer_orders where id = p_order_id for update;
  if v_order.id is null or v_order.payment_method is distinct from 'online' or v_order.online_pay_status is null then
    raise exception 'Ese pedido no se paga online';
  end if;
  v_new := case
    when p_status = 'approved' and coalesce(p_amount, 0) >= v_order.online_pay_amount - 0.01 then 'aprobado'
    when p_status in ('refunded', 'charged_back') and v_order.online_pay_status = 'aprobado'
         and p_payment_id is not distinct from v_order.mp_payment_id then 'devuelto'
    when p_status in ('rejected', 'cancelled') and v_order.online_pay_status in ('pendiente', 'rechazado') then 'rechazado'
    else v_order.online_pay_status end;
  -- Un pago aprobado no se pisa con otro intento rechazado, ni se cambia por otro pago.
  if v_new = v_order.online_pay_status then return v_new; end if;

  if v_new = 'aprobado' then
    v_money := replace(to_char(least(p_amount, v_order.total), 'FM999,999,990'), ',', '.');
    update public.customer_orders set online_pay_status = 'aprobado', mp_payment_id = p_payment_id, online_paid_at = now(),
      deposit = least(round(p_amount, 2), total), updated_at = now(),
      notes = left(regexp_replace(coalesce(notes, ''), 'PAGO ONLINE (pendiente|rechazado) \(\$[0-9.]+\)', 'PAGÓ ONLINE $' || v_money || ' (Mercado Pago)'), 300)
    where id = p_order_id;
  elsif v_new = 'devuelto' then
    update public.customer_orders set online_pay_status = 'devuelto', deposit = 0, updated_at = now(),
      notes = left(regexp_replace(coalesce(notes, ''), 'PAGÓ ONLINE \$[0-9.]+ \(Mercado Pago\)', 'PAGO ONLINE DEVUELTO'), 300)
    where id = p_order_id;
  else
    update public.customer_orders set online_pay_status = 'rechazado', updated_at = now(),
      notes = left(replace(coalesce(notes, ''), 'PAGO ONLINE pendiente', 'PAGO ONLINE rechazado'), 300)
    where id = p_order_id;
  end if;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_order.company_id, null, 'store.online_payment', 'customer_order', p_order_id,
          jsonb_build_object('status', v_new, 'mp_status', p_status, 'payment_id', p_payment_id, 'amount', p_amount));
  return v_new;
end;
$$;
revoke all on function public.store_set_online_payment(uuid, text, text, numeric) from public, anon, authenticated;
grant execute on function public.store_set_online_payment(uuid, text, text, numeric) to service_role;

-- La pantalla de la tienda: si la empresa tiene la cuenta de Mercado Pago conectada (para ofrecer "Pagar online").
create or replace function public.online_store_has_mp()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.store_has_mp(public.current_company_id());
$$;
revoke all on function public.online_store_has_mp() from public, anon;
grant execute on function public.online_store_has_mp() to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('269_tienda_cobro_online') on conflict do nothing;
