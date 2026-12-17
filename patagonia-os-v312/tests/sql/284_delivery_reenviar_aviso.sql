-- Pruebas de la migración 284 (Delivery: la cajera avisa o reenvía el aviso de un pedido que ya salió). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

-- A: Delivery + WhatsApp conectado. B: Delivery sin WhatsApp.
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d8401', 'Carnes Haedo', 9841, 'estandar', '{pedidos,delivery,whatsapp}'),
  ('00000000-0000-0000-0000-0000000d8411', 'Carniceria sin whatsapp', 9842, 'estandar', '{pedidos,delivery}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d8402', '00000000-0000-0000-0000-0000000d8401', 'Haedo'),
  ('00000000-0000-0000-0000-0000000d8412', '00000000-0000-0000-0000-0000000d8411', 'Local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d8403', 'caja@reenviar'), ('00000000-0000-0000-0000-0000000d8413', 'caja@reenviar2');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d8403', '00000000-0000-0000-0000-0000000d8401', '00000000-0000-0000-0000-0000000d8402', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d8413', '00000000-0000-0000-0000-0000000d8411', '00000000-0000-0000-0000-0000000d8412', 'Cajero', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d8405', '00000000-0000-0000-0000-0000000d8401', '1', 'Vacío', 'kg', 9000, 16900),
  ('00000000-0000-0000-0000-0000000d8415', '00000000-0000-0000-0000-0000000d8411', '1', 'Asado', 'kg', 9000, 15000);
insert into whatsapp_numbers (id, company_id, phone_number_id, display_phone, provider) values
  ('00000000-0000-0000-0000-0000000d8406', '00000000-0000-0000-0000-0000000d8401', 'web-test-8406', '+5491126680000', 'web');
insert into whatsapp_web_state (number_id, status) values ('00000000-0000-0000-0000-0000000d8406', 'conectado');
-- Marta ya le escribió alguna vez: su chat se reusa.
insert into whatsapp_contacts (id, company_id, wa_id) values
  ('00000000-0000-0000-0000-0000000d8407', '00000000-0000-0000-0000-0000000d8401', '5491155550000');
insert into whatsapp_chats (id, company_id, number_id, contact_id, wa_id) values
  ('00000000-0000-0000-0000-0000000d8408', '00000000-0000-0000-0000-0000000d8401', '00000000-0000-0000-0000-0000000d8406',
   '00000000-0000-0000-0000-0000000d8407', '5491155550000');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d8403', true);

do $$
declare
  v1 uuid; v2 uuid;
  r jsonb;
begin
  -- Pablo sale sin celular; Marta con celular.
  v1 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8402', null, 'Pablo', null,
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8405","quantity":1}]'::jsonb);
  v2 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8402', null, 'Marta', '11 5555-0000',
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8405","quantity":1}]'::jsonb);
  perform public.set_order_delivery(v1, 'envio', 'Gaona 3400, Ramos', 0);
  perform public.set_order_delivery(v2, 'envio', 'Rivadavia 15230, Haedo', 0);
  perform public.delivery_order_charged(v1, null, 30300);
  perform public.delivery_order_charged(v2, null, 12000);

  -- Antes de salir no se avisa por acá.
  begin
    perform public.delivery_notify_order(v1, '11 4444-3333');
    raise exception 'avisó un pedido que no salió';
  exception when raise_exception then
    if sqlerrm = 'avisó un pedido que no salió' then raise; end if;
  end;

  r := public.delivery_dispatch(array[v1, v2], 'Juan');
  r := public.delivery_notify_trip((r->>'trip_id')::uuid);
  if (r->>'sent')::int <> 1 then raise exception 'al salir: %', r; end if;

  -- Sin celular y sin poner uno: lo dice.
  r := public.delivery_notify_order(v1, null);
  if (r->>'sent')::int <> 0 or r->'skipped'->0->>'reason' <> 'sin_telefono' then raise exception 'sin celular: %', r; end if;
  -- Un celular que no se entiende: no se guarda.
  begin
    perform public.delivery_notify_order(v1, '4444-3333');
    raise exception 'aceptó un celular sin área';
  exception when raise_exception then
    if sqlerrm = 'aceptó un celular sin área' then raise; end if;
  end;
  -- La cajera pone el celular y sale el aviso.
  r := public.delivery_notify_order(v1, '11 4444-3333');
  if (r->>'sent')::int <> 1 or jsonb_array_length(r->'skipped') <> 0 then raise exception 'con celular: %', r; end if;
  if (select customer_phone from public.customer_orders where id = v1) <> '11 4444-3333' then raise exception 'no guardó el celular'; end if;
  -- Reenviar a Marta: sale otra vez (solo el de ella).
  r := public.delivery_notify_order(v2, null);
  if (r->>'sent')::int <> 1 then raise exception 'reenviar: %', r; end if;
  perform set_config('test.v1', v1::text, false);
end $$;

reset role;
do $$
begin
  -- Marta 2 (al salir + reenviado), Pablo 1.
  if (select count(*) from public.whatsapp_messages where company_id = '00000000-0000-0000-0000-0000000d8401' and status = 'queued') <> 3 then
    raise exception 'mensajes en cola: %', (select count(*) from public.whatsapp_messages where company_id = '00000000-0000-0000-0000-0000000d8401' and status = 'queued');
  end if;
  if not exists (select 1 from public.whatsapp_chats where wa_id = '5491144443333' and company_id = '00000000-0000-0000-0000-0000000d8401') then
    raise exception 'no armó el chat de Pablo';
  end if;
end $$;

-- Otra empresa no puede avisar este pedido.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d8413', true);
do $$
begin
  begin
    perform public.delivery_notify_order(current_setting('test.v1')::uuid, '11 4444-3333');
    raise exception 'avisó un pedido de otra empresa';
  exception when raise_exception then
    if sqlerrm = 'avisó un pedido de otra empresa' then raise; end if;
  end;
end $$;

-- El cadete (anon) no.
reset role;
set local role anon;
do $$
begin
  begin
    perform public.delivery_notify_order(gen_random_uuid(), null);
    raise exception 'anon pudo avisar';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
rollback;
