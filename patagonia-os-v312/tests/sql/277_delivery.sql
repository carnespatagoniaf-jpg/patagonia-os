-- Pruebas de la migración 277 (Delivery: cobrado pesado, sale con el cadete, link del cadete y rendición). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

-- A: Pedidos + Delivery. B: solo Pedidos (como las carnicerías de hoy).
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d7701', 'Carniceria delivery', 9771, 'estandar', '{pedidos,delivery}'),
  ('00000000-0000-0000-0000-0000000d7711', 'Carniceria sin delivery', 9772, 'estandar', '{pedidos}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d7702', '00000000-0000-0000-0000-0000000d7701', 'Haedo'),
  ('00000000-0000-0000-0000-0000000d7712', '00000000-0000-0000-0000-0000000d7711', 'Local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d7703', 'caja@delivery'), ('00000000-0000-0000-0000-0000000d7713', 'caja@sindelivery');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d7703', '00000000-0000-0000-0000-0000000d7701', '00000000-0000-0000-0000-0000000d7702', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d7713', '00000000-0000-0000-0000-0000000d7711', '00000000-0000-0000-0000-0000000d7712', 'Cajero', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d7705', '00000000-0000-0000-0000-0000000d7701', '1', 'Vacío', 'kg', 9000, 16900),
  ('00000000-0000-0000-0000-0000000d7715', '00000000-0000-0000-0000-0000000d7711', '1', 'Asado', 'kg', 9000, 15000);
-- La venta de Mostrador con el peso real (1,080 kg × 25.000 = 27.000); acá alcanza con la fila.
insert into pos_sales (id, company_id, branch_id, total, created_by) values
  ('00000000-0000-0000-0000-0000000d7706', '00000000-0000-0000-0000-0000000d7701', '00000000-0000-0000-0000-0000000d7702', 27000, '00000000-0000-0000-0000-0000000d7703');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d7703', true);

do $$
declare
  v1 uuid; v2 uuid; v3 uuid;
  r jsonb;
  v_token text;
  v_trip uuid;
begin
  -- Pedido 1: pagó 25.000 online (seña), lo pesan y da 27.000: el cadete cobra 2.000.
  v1 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d7702', null, 'Marta', '1155550000',
    current_date, null, null, 25000, 25000, '[{"product_id":"00000000-0000-0000-0000-0000000d7705","quantity":1}]'::jsonb);
  -- Pedido 2: sin pagar, sin venta (quedó en la cola sin conexión): cobra el total que manda la caja.
  v2 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d7702', null, 'Pablo', null,
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d7705","quantity":2}]'::jsonb);
  -- Pedido 3: retira en el local.
  v3 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d7702', null, 'Retira', null,
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d7705","quantity":1}]'::jsonb);
  perform set_config('test.v1', v1::text, false);
  perform set_config('test.v2', v2::text, false);

  -- Envío sin dirección: no.
  begin
    perform public.set_order_delivery(v1, 'envio', '', 1500);
    raise exception 'aceptó un envío sin dirección';
  exception when raise_exception then
    if sqlerrm = 'aceptó un envío sin dirección' then raise; end if;
  end;
  perform public.set_order_delivery(v1, 'envio', 'Rivadavia 15230, Haedo', 1500);
  perform public.set_order_delivery(v2, 'envio', 'Gaona 3400, Ramos', 2500);

  -- Un pedido de retiro no se cobra como envío.
  begin
    perform public.delivery_order_charged(v3, null, 1000);
    raise exception 'cobró como envío un retiro';
  exception when raise_exception then
    if sqlerrm = 'cobró como envío un retiro' then raise; end if;
  end;

  -- No sale si no está listo (cobrado).
  begin
    perform public.delivery_dispatch(array[v1], 'Juan');
    raise exception 'salió sin estar listo';
  exception when raise_exception then
    if sqlerrm = 'salió sin estar listo' then raise; end if;
  end;

  r := public.delivery_order_charged(v1, '00000000-0000-0000-0000-0000000d7706', 1);
  if (r->>'charged_total')::numeric <> 27000 or (r->>'collect_amount')::numeric <> 2000 then
    raise exception 'el total no salió de la venta: %', r;
  end if;
  r := public.delivery_order_charged(v2, null, 33800);
  if (r->>'collect_amount')::numeric <> 33800 then raise exception 'sin venta no tomó el total de la caja: %', r; end if;
  if (select status from public.customer_orders where id = v1) <> 'listo' then raise exception 'no quedó listo'; end if;

  r := public.delivery_dispatch(array[v1, v2], 'Juan');
  v_token := r->>'token';
  v_trip := (r->>'trip_id')::uuid;
  perform set_config('test.token', v_token, false);
  perform set_config('test.trip', v_trip::text, false);
  if length(v_token) < 64 then raise exception 'link muy corto'; end if;
  if (select count(*) from public.customer_orders where delivery_trip_id = v_trip and status = 'en_camino') <> 2 then
    raise exception 'no salieron los dos';
  end if;
  if (select count(*) from public.delivery_trips where id = v_trip) <> 1 then raise exception 'la cajera no ve el viaje'; end if;

  -- Rendir con entregas sin marcar: no.
  begin
    perform public.delivery_settle_trip(v_trip, 0, null);
    raise exception 'rindió con entregas en camino';
  exception when raise_exception then
    if sqlerrm = 'rindió con entregas en camino' then raise; end if;
  end;

  -- Desde el local: Pablo no estaba, vuelve a listo.
  if public.delivery_staff_mark(v2, 'no_estaba', null, null) <> 'no_estaba' then raise exception 'no marcó no estaba'; end if;
  if (select status from public.customer_orders where id = v2) <> 'listo' then raise exception 'no volvió a listo'; end if;
end $$;

-- La otra empresa (sin Delivery) no puede usar nada de esto.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d7713', true);
do $$
declare v uuid;
begin
  if (select count(*) from public.delivery_trips) <> 0 then raise exception 've viajes de otra empresa'; end if;
  v := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d7712', null, 'Cliente', null,
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d7715","quantity":1}]'::jsonb);
  begin
    perform public.set_order_delivery(v, 'envio', 'Calle 123, Morón', 0);
    raise exception 'sin Delivery pudo cargar un envío';
  exception when raise_exception then
    if sqlerrm = 'sin Delivery pudo cargar un envío' then raise; end if;
  end;
  begin
    perform public.delivery_staff_mark(current_setting('test.v1')::uuid, 'entregado', 'efectivo', 1);
    raise exception 'marcó una entrega de otra empresa';
  exception when raise_exception then
    if sqlerrm = 'marcó una entrega de otra empresa' then raise; end if;
  end;
end $$;

-- El cadete, sin usuario, con el link.
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare r jsonb;
begin
  r := public.delivery_courier_view('x' || current_setting('test.token'));
  if (r->>'ok')::boolean then raise exception 'un link cambiado anduvo'; end if;
  r := public.delivery_courier_view(current_setting('test.token'));
  if not (r->>'ok')::boolean or jsonb_array_length(r->'orders') <> 2 or r->>'courier' <> 'Juan' then
    raise exception 'el cadete no ve su viaje: %', r;
  end if;

  -- Tiene que cobrar: sin decir cómo, no.
  begin
    perform public.delivery_courier_mark(current_setting('test.token'), current_setting('test.v1')::uuid, 'entregado', null, null);
    raise exception 'entregó sin decir cómo pagó';
  exception when raise_exception then
    if sqlerrm = 'entregó sin decir cómo pagó' then raise; end if;
  end;
  if public.delivery_courier_mark(current_setting('test.token'), current_setting('test.v1')::uuid, 'entregado', 'efectivo', null) <> 'entregado' then
    raise exception 'no marcó entregado';
  end if;
  -- Dos veces: no.
  begin
    perform public.delivery_courier_mark(current_setting('test.token'), current_setting('test.v1')::uuid, 'entregado', 'efectivo', null);
    raise exception 'marcó dos veces';
  exception when raise_exception then
    if sqlerrm = 'marcó dos veces' then raise; end if;
  end;

  -- anon no lee tablas.
  begin
    perform 1 from public.delivery_trips;
    raise exception 'anon leyó los viajes';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d7703', true);
do $$
declare r jsonb;
begin
  if (select collected_amount from public.customer_orders where id = current_setting('test.v1')::uuid) <> 2000 then
    raise exception 'no guardó lo cobrado';
  end if;
  r := public.delivery_settle_trip(current_setting('test.trip')::uuid, 1500, 'Faltaron 500');
  if (r->>'cash_expected')::numeric <> 2000 or (r->>'difference')::numeric <> -500 then raise exception 'rendición mal: %', r; end if;
  begin
    perform public.delivery_settle_trip(current_setting('test.trip')::uuid, 2000, null);
    raise exception 'rindió dos veces';
  exception when raise_exception then
    if sqlerrm = 'rindió dos veces' then raise; end if;
  end;
  -- Rendido: el link ya no anda.
  r := public.delivery_courier_view(current_setting('test.token'));
  if (r->>'ok')::boolean then raise exception 'el link sigue andando después de rendir'; end if;
end $$;

rollback;
