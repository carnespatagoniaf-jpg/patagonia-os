-- Pruebas de la migración 285 (avisos "listo para retirar" y "gracias por tu compra"). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

-- A: Delivery + WhatsApp conectado. B: Delivery sin WhatsApp.
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d8501', 'Carnes Haedo', 9851, 'estandar', '{pedidos,delivery,whatsapp}'),
  ('00000000-0000-0000-0000-0000000d8511', 'Carniceria sin whatsapp', 9852, 'estandar', '{pedidos,delivery}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d8502', '00000000-0000-0000-0000-0000000d8501', 'Haedo'),
  ('00000000-0000-0000-0000-0000000d8512', '00000000-0000-0000-0000-0000000d8511', 'Local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d8503', 'caja@avisos285'), ('00000000-0000-0000-0000-0000000d8513', 'caja@sinwa285');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d8503', '00000000-0000-0000-0000-0000000d8501', '00000000-0000-0000-0000-0000000d8502', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d8513', '00000000-0000-0000-0000-0000000d8511', '00000000-0000-0000-0000-0000000d8512', 'Cajero', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d8505', '00000000-0000-0000-0000-0000000d8501', '1', 'Vacío', 'kg', 9000, 16900),
  ('00000000-0000-0000-0000-0000000d8515', '00000000-0000-0000-0000-0000000d8511', '1', 'Asado', 'kg', 9000, 15000);
insert into whatsapp_numbers (id, company_id, phone_number_id, display_phone, provider) values
  ('00000000-0000-0000-0000-0000000d8506', '00000000-0000-0000-0000-0000000d8501', 'web-test-8506', '+5491126680000', 'web');
insert into whatsapp_web_state (number_id, status) values ('00000000-0000-0000-0000-0000000d8506', 'conectado');
-- Marta ya le escribió alguna vez: su chat se reusa.
insert into whatsapp_contacts (id, company_id, wa_id) values
  ('00000000-0000-0000-0000-0000000d8507', '00000000-0000-0000-0000-0000000d8501', '5491155550000');
insert into whatsapp_chats (id, company_id, number_id, contact_id, wa_id) values
  ('00000000-0000-0000-0000-0000000d8508', '00000000-0000-0000-0000-0000000d8501', '00000000-0000-0000-0000-0000000d8506',
   '00000000-0000-0000-0000-0000000d8507', '5491155550000');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d8503', true);

do $$
declare
  v_ret uuid; v_env uuid; v_env2 uuid;
  r jsonb;
begin
  -- Retiro: total 20.000, seña 5.000.
  v_ret := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8502', null, 'Marta Gómez', '11 5555-0000',
    current_date, null, null, 20000, 5000, '[{"product_id":"00000000-0000-0000-0000-0000000d8505","quantity":1}]'::jsonb);
  begin
    perform public.order_notify_ready(v_ret);
    raise exception 'avisó listo un pedido pendiente';
  exception when raise_exception then
    if sqlerrm = 'avisó listo un pedido pendiente' then raise; end if;
  end;
  perform public.set_customer_order_status(v_ret, 'listo');
  r := public.order_notify_ready(v_ret);
  if (r->>'sent')::int <> 1 then raise exception 'listo para retirar: %', r; end if;
  perform set_config('test.ret', v_ret::text, false);

  -- Envío avisado al salir: al entregarlo llega el gracias. Otro sin celular: no.
  v_env := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8502', null, 'Pablo', '11 4444-3333',
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8505","quantity":1}]'::jsonb);
  v_env2 := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8502', null, 'Sin celu', null,
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8505","quantity":1}]'::jsonb);
  perform public.set_order_delivery(v_env, 'envio', 'Gaona 3400, Ramos', 0);
  perform public.set_order_delivery(v_env2, 'envio', 'Directorio 100, Haedo', 0);
  begin
    perform public.order_notify_ready(v_env);
    raise exception 'avisó listo para retirar un envío';
  exception when raise_exception then
    if sqlerrm = 'avisó listo para retirar un envío' then raise; end if;
  end;
  perform public.delivery_order_charged(v_env, null, 12000);
  perform public.delivery_order_charged(v_env2, null, 8000);
  r := public.delivery_dispatch(array[v_env, v_env2], 'Juan');
  r := public.delivery_notify_trip((r->>'trip_id')::uuid);
  if (r->>'sent')::int <> 1 or r->'skipped'->0->>'reason' <> 'sin_telefono' then raise exception 'al salir: %', r; end if;
  perform public.delivery_staff_mark(v_env, 'entregado', 'efectivo', 12000);
  perform public.delivery_staff_mark(v_env2, 'entregado', 'efectivo', 8000);
  perform set_config('test.env', v_env::text, false);
  perform set_config('test.env2', v_env2::text, false);
end $$;

reset role;
do $$
declare
  v_body text;
begin
  select m.body into v_body from public.whatsapp_messages m join public.whatsapp_chats ch on ch.id = m.chat_id
  where ch.wa_id = '5491155550000' and m.company_id = '00000000-0000-0000-0000-0000000d8501' and m.body like '%listo para retirar%';
  if v_body is null or v_body not like 'Hola Marta! Tu pedido de Carnes Haedo ya está listo para retirar.%' or v_body not like '%Te queda por pagar $15.000.%' then
    raise exception 'listo: %', v_body;
  end if;
  if (select ready_notified_at from public.customer_orders where id = current_setting('test.ret')::uuid) is null then raise exception 'no marcó avisado'; end if;

  select m.body into v_body from public.whatsapp_messages m join public.whatsapp_chats ch on ch.id = m.chat_id
  where ch.wa_id = '5491144443333' and m.body like '¡Gracias%';
  if v_body is null or v_body not like '¡Gracias por tu compra, Pablo! Cualquier cosa escribinos por acá. Carnes Haedo' then
    raise exception 'gracias: %', v_body;
  end if;
  if (select thanks_notified_at from public.customer_orders where id = current_setting('test.env')::uuid) is null then raise exception 'no marcó gracias'; end if;
  if (select thanks_notified_at from public.customer_orders where id = current_setting('test.env2')::uuid) is not null then raise exception 'gracias sin aviso previo'; end if;
  -- Marta: listo. Pablo: salió + gracias. Nada más.
  if (select count(*) from public.whatsapp_messages where company_id = '00000000-0000-0000-0000-0000000d8501' and status = 'queued') <> 3 then
    raise exception 'mensajes en cola: %', (select count(*) from public.whatsapp_messages where company_id = '00000000-0000-0000-0000-0000000d8501' and status = 'queued');
  end if;
end $$;

-- Sin WhatsApp: el listo no sale y lo dice.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d8513', true);
do $$
declare
  v uuid;
  r jsonb;
begin
  v := public.save_customer_order(null, '00000000-0000-0000-0000-0000000d8512', null, 'Ana', '11 6666-0000',
    current_date, null, null, null, 0, '[{"product_id":"00000000-0000-0000-0000-0000000d8515","quantity":1}]'::jsonb);
  perform public.set_customer_order_status(v, 'listo');
  r := public.order_notify_ready(v);
  if (r->>'sent')::int <> 0 or r->>'reason' <> 'sin_whatsapp' then raise exception 'sin WhatsApp: %', r; end if;
  -- Pedido de otra empresa: no.
  begin
    perform public.order_notify_ready(current_setting('test.ret')::uuid);
    raise exception 'avisó un pedido de otra empresa';
  exception when raise_exception then
    if sqlerrm = 'avisó un pedido de otra empresa' then raise; end if;
  end;
end $$;

reset role;
set local role anon;
do $$
begin
  begin
    perform public.order_notify_ready(gen_random_uuid());
    raise exception 'anon pudo avisar';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
rollback;
