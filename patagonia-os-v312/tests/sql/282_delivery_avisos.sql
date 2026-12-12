-- Pruebas de la migración 282 (Delivery: aviso al cliente por el WhatsApp del sistema cuando sale el pedido). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

-- Celulares → número de WhatsApp.
do $$
begin
  if public.delivery_wa_id('11 5555-0000') <> '5491155550000' then raise exception 'celular de CABA: %', public.delivery_wa_id('11 5555-0000'); end if;
  if public.delivery_wa_id('011 15 5555-0000') <> '5491155550000' then raise exception 'con 0 y 15: %', public.delivery_wa_id('011 15 5555-0000'); end if;
  if public.delivery_wa_id('+54 9 11 5555 0000') <> '5491155550000' then raise exception 'con +54 9'; end if;
  if public.delivery_wa_id('+54 11 5555 0000') <> '5491155550000' then raise exception 'con +54 sin 9'; end if;
  if public.delivery_wa_id('221 15 625-3644') <> '5492216253644' then raise exception 'La Plata con 15: %', public.delivery_wa_id('221 15 625-3644'); end if;
  if public.delivery_wa_id('+598 91 235 231') <> '59891235231' then raise exception 'Uruguay: %', public.delivery_wa_id('+598 91 235 231'); end if;
  if public.delivery_wa_id('4444-3333') is not null then raise exception 'un fijo sin área no se adivina'; end if;
  if public.delivery_wa_id(null) is not null then raise exception 'sin número'; end if;
  if public.delivery_money(27000) <> '$27.000' or public.delivery_money(1234567.5) <> '$1.234.567,50' then
    raise exception 'plata: % %', public.delivery_money(27000), public.delivery_money(1234567.5);
  end if;
end $$;

-- A: Delivery + WhatsApp conectado. B: Delivery sin WhatsApp.
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d8201', 'Carnes Haedo', 9821, 'estandar', '{pedidos,delivery,whatsapp}'),
  ('00000000-0000-0000-0000-0000000d8211', 'Carniceria sin whatsapp', 9822, 'estandar', '{pedidos,delivery}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d8202', '00000000-0000-0000-0000-0000000d8201', 'Haedo'),
  ('00000000-0000-0000-0000-0000000d8212', '00000000-0000-0000-0000-0000000d8211', 'Local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d8203', 'caja@avisos'), ('00000000-0000-0000-0000-0000000d8213', 'caja@sinwa');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d8203', '00000000-0000-0000-0000-0000000d8201', '00000000-0000-0000-0000-0000000d8202', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d8213', '00000000-0000-0000-0000-0000000d8211', '00000000-0000-0000-0000-0000000d8212', 'Cajero', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d8205', '00000000-0000-0000-0000-0000000d8201', '1', 'Vacío', 'kg', 9000, 16900),
  ('00000000-0000-0000-0000-0000000d8215', '00000000-0000-0000-0000-0000000d8211', '1', 'Asado', 'kg', 9000, 15000);
insert into whatsapp_numbers (id, company_id, phone_number_id, display_phone, provider) values
  ('00000000-0000-0000-0000-0000000d8206', '00000000-0000-0000-0000-0000000d8201', 'web-test-8206', '+5491126680000', 'web');
insert into whatsapp_web_state (number_id, status) values ('00000000-0000-0000-0000-0000000d8206', 'conectado');
-- Marta ya le escribió alguna vez: su chat se reusa.
insert into whatsapp_contacts (id, company_id, wa_id) values
  ('00000000-0000-0000-0000-0000000d8207', '00000000-0000-0000-0000-0000000d8201', '5491155550000');
insert into whatsapp_chats (id, company_id, number_id, contact_id, wa_id) values
  ('00000000-0000-0000-0000-0000000d8208', '00000000-0000-0000-0000-0000000d8201', '00000000-0000-0000-0000-0000000d8206',
   '00000000-0000-0000-0000-0000000d8207', '5491155550000');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d8203', true);

do $$
declare
  v1 uuid; v2 uuid; v3 uuid;
  r jsonb;
  v_trip uuid;
begin
  v1 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8202', null, 'Marta Gómez', '11 5555-0000',
    current_date, null, null, 25000, 25000, '[{"product_id":"00000000-0000-0000-0000-0000000d8205","quantity":1}]'::jsonb);
  v2 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8202', null, 'Pablo', '011 15 4444-3333',
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8205","quantity":2}]'::jsonb);
  v3 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8202', null, 'Sin celu', null,
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8205","quantity":1}]'::jsonb);
  perform public.set_order_delivery(v1, 'envio', 'Rivadavia 15230, Haedo', 0);
  perform public.set_order_delivery(v2, 'envio', 'Gaona 3400, Ramos', 0);
  perform public.set_order_delivery(v3, 'envio', 'Directorio 100, Haedo', 0);
  perform public.delivery_order_charged(v1, null, 25000);   -- ya pagó todo
  perform public.delivery_order_charged(v2, null, 33800.5); -- cobra el cadete
  perform public.delivery_order_charged(v3, null, 10000);
  r := public.delivery_dispatch(array[v1, v2, v3], 'Juan');
  v_trip := (r->>'trip_id')::uuid;

  r := public.delivery_notify_trip(v_trip);
  if (r->>'sent')::int <> 2 then raise exception 'tenían que salir 2 avisos: %', r; end if;
  if jsonb_array_length(r->'skipped') <> 1 or r->'skipped'->0->>'reason' <> 'sin_telefono' then raise exception 'el sin celular: %', r; end if;

  -- Dos veces el mismo viaje: no se repite.
  r := public.delivery_notify_trip(v_trip);
  if (r->>'sent')::int <> 0 then raise exception 'avisó dos veces: %', r; end if;
end $$;

-- Lo que quedó en la cola (se mira como administrador: el cajero no ve los chats).
reset role;
do $$
declare
  v_body text;
begin
  -- Marta: en su chat de siempre, sin cobro.
  select body into v_body from public.whatsapp_messages where chat_id = '00000000-0000-0000-0000-0000000d8208' and status = 'queued';
  if v_body is null or v_body not like 'Hola Marta! Tu pedido de Carnes Haedo ya salió con Juan.%' or v_body not like '%Ya está pago%' then
    raise exception 'mensaje de Marta: %', v_body;
  end if;
  -- Pablo: chat nuevo con el número bien armado y lo que cobra el cadete.
  select m.body into v_body from public.whatsapp_messages m join public.whatsapp_chats ch on ch.id = m.chat_id
  where ch.wa_id = '5491144443333' and m.status = 'queued';
  if v_body is null or v_body not like '%Tené listos $33.800,50 (efectivo, QR o transferencia).%' or v_body not like '%Dirección: Gaona 3400, Ramos%' then
    raise exception 'mensaje de Pablo: %', v_body;
  end if;

  if (select count(*) from public.whatsapp_messages where status = 'queued' and company_id = '00000000-0000-0000-0000-0000000d8201') <> 2 then
    raise exception 'quedaron mensajes de más';
  end if;
end $$;
set local role authenticated;

-- B sin WhatsApp: no avisa, pero no falla.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d8213', true);
do $$
declare
  v uuid;
  r jsonb;
begin
  v := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8212', null, 'Ana', '11 6666-0000',
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8215","quantity":1}]'::jsonb);
  perform public.set_order_delivery(v, 'envio', 'Belgrano 10, Morón', 0);
  perform public.delivery_order_charged(v, null, 5000);
  r := public.delivery_dispatch(array[v], 'Leo');
  r := public.delivery_notify_trip((r->>'trip_id')::uuid);
  if (r->>'sent')::int <> 0 or r->>'reason' <> 'sin_whatsapp' then raise exception 'sin WhatsApp: %', r; end if;

  -- Un viaje de otra empresa: no.
  begin
    perform public.delivery_notify_trip((select id from public.delivery_trips where courier_name = 'Juan' limit 1));
    raise exception 'avisó un viaje de otra empresa';
  exception when raise_exception then
    if sqlerrm = 'avisó un viaje de otra empresa' then raise; end if;
  end;
end $$;

-- El cadete (anon) no puede avisar.
reset role;
set local role anon;
do $$
begin
  begin
    perform public.delivery_notify_trip(gen_random_uuid());
    raise exception 'anon pudo avisar';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
rollback;
