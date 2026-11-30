-- Pruebas de la migración 218 (WhatsApp por QR: conectar, QR solo para quien conecta, cola, mensajes del celular).
-- Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, features) values
  ('00000000-0000-0000-0000-0000000b2181', 'Carnicería 218', 99281, array['whatsapp']),
  ('00000000-0000-0000-0000-0000000b2182', 'Otra 218', 99282, array['whatsapp']);
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000b218a', '00000000-0000-0000-0000-0000000b2181', 'Centro'),
  ('00000000-0000-0000-0000-0000000b218b', '00000000-0000-0000-0000-0000000b2181', 'Norte'),
  ('00000000-0000-0000-0000-0000000b218f', '00000000-0000-0000-0000-0000000b2182', 'Única');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000b2185', 'duenio@218'), ('00000000-0000-0000-0000-0000000b2186', 'cajera@218'),
  ('00000000-0000-0000-0000-0000000b2187', 'encargado-norte@218'), ('00000000-0000-0000-0000-0000000b2188', 'otro@218');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000b2185', '00000000-0000-0000-0000-0000000b2181', '00000000-0000-0000-0000-0000000b218a', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000b2186', '00000000-0000-0000-0000-0000000b2181', '00000000-0000-0000-0000-0000000b218a', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000b2187', '00000000-0000-0000-0000-0000000b2181', '00000000-0000-0000-0000-0000000b218b', 'Encargado Norte', 'manager'),
  ('00000000-0000-0000-0000-0000000b2188', '00000000-0000-0000-0000-0000000b2182', '00000000-0000-0000-0000-0000000b218f', 'Otro', 'owner');

create function pg_temp.must_fail(p_sql text, p_label text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    return;
  end;
  raise exception 'Tendría que haber fallado: %', p_label;
end $$;
grant execute on function pg_temp.must_fail(text, text) to authenticated;

set local role authenticated;

-- 1. La cajera no conecta; el encargado de Norte solo su local; el dueño conecta para todos los locales.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2186', true);
select pg_temp.must_fail($q$select public.whatsapp_web_connect(null)$q$, 'cajera conecta');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2187', true);
select pg_temp.must_fail($q$select public.whatsapp_web_connect(null)$q$, 'encargado para todos');
select pg_temp.must_fail($q$select public.whatsapp_web_connect('00000000-0000-0000-0000-0000000b218a')$q$, 'encargado otro local');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2185', true);
do $$
declare v_id uuid; v_again uuid;
begin
  v_id := public.whatsapp_web_connect(null);
  v_again := public.whatsapp_web_connect(null);
  if v_id <> v_again then raise exception 'volver a pedir creó otro número'; end if;
  if (select status from public.whatsapp_web_status()) <> 'pendiente' then raise exception 'estado inicial'; end if;
  perform set_config('test.number', v_id::text, true);
end $$;
select pg_temp.must_fail($q$select * from public.whatsapp_web_state$q$, 'leer el estado directo');
select pg_temp.must_fail($q$select * from public.whatsapp_web_auth$q$, 'leer las claves');

-- 2. El puente escribe el QR: lo ve el dueño, no la cajera. Después queda conectado.
reset role;
update public.whatsapp_web_state set status = 'qr', qr = '2@QRDEPRUEBA', updated_at = now();
set local role authenticated;
do $$
begin
  if (select qr from public.whatsapp_web_status()) is distinct from '2@QRDEPRUEBA' then raise exception 'el dueño no ve el QR'; end if;
  if not (select can_manage from public.whatsapp_web_status()) then raise exception 'el dueño tendría que poder'; end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2186', true);
do $$
begin
  if (select count(*) from public.whatsapp_web_status()) <> 1 then raise exception 'la cajera no ve la conexión'; end if;
  if (select qr from public.whatsapp_web_status()) is not null then raise exception 'la cajera ve el QR'; end if;
  if (select can_manage from public.whatsapp_web_status()) then raise exception 'la cajera no maneja'; end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2188', true);
do $$
begin
  if exists (select 1 from public.whatsapp_web_status()) then raise exception 'otra empresa ve la conexión'; end if;
end $$;

-- 3. Entra un mensaje por QR y la cajera contesta: queda en cola (sin regla de 24 h), el puente lo manda.
reset role;
update public.whatsapp_web_state set status = 'conectado', qr = null, phone = '5491160232677';
set local role service_role;
do $$
declare r jsonb; v_msg uuid;
begin
  r := public.whatsapp_receive('web-' || current_setting('test.number'), '5491155551234', 'Marta', 'QR.A1', 'text', 'hola', null, null, null, now() - interval '3 days');
  if not (r->>'ok')::boolean then raise exception 'recibir por QR: %', r; end if;
  perform set_config('test.chat', r->>'chat_id', true);
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2186', true);
do $$
declare r jsonb;
begin
  r := public.whatsapp_prepare_send(current_setting('test.chat')::uuid);
  if r->>'provider' <> 'web' or not (r->>'window_open')::boolean then raise exception 'preparar por QR: %', r; end if;
end $$;
select pg_temp.must_fail($q$select public.whatsapp_queue_send(current_setting('test.chat')::uuid, auth.uid(), 'x')$q$, 'encolar desde la web');
reset role;
set local role service_role;
do $$
declare v_msg uuid;
begin
  v_msg := public.whatsapp_queue_send(current_setting('test.chat')::uuid, '00000000-0000-0000-0000-0000000b2186', 'Vacío $14.900');
  if (select status from public.whatsapp_messages where id = v_msg) <> 'queued' then raise exception 'cola'; end if;
  if (select last_preview from public.whatsapp_chats where id = current_setting('test.chat')::uuid) <> 'Vacío $14.900' then raise exception 'vista previa'; end if;
  -- El puente lo manda: le pone el id y queda enviado; el eco de WhatsApp con ese mismo id no lo duplica.
  update public.whatsapp_messages set wa_message_id = 'QR.OUT1', status = 'sent' where id = v_msg;
  perform public.whatsapp_phone_sent('web-' || current_setting('test.number'), '5491155551234', 'QR.OUT1', 'text', 'Vacío $14.900', null, null, null, now());
  if (select count(*) from public.whatsapp_messages where direction = 'out') <> 1 then raise exception 'eco duplicado'; end if;

  -- Contestado desde el celular a alguien nuevo: aparece el chat, sin sin-leer.
  perform public.whatsapp_phone_sent('web-' || current_setting('test.number'), '5491177778888', 'QR.PH1', 'text', 'Hola Juan, ya está tu pedido', null, null, null, now());
  if (select unread from public.whatsapp_chats where wa_id = '5491177778888') <> 0 then raise exception 'chat nuevo con sin leer'; end if;
  if (select messages_in from public.whatsapp_contacts where wa_id = '5491177778888') <> 0 then raise exception 'contó como recibido'; end if;
end $$;

-- 4. Desconectar: lo que estaba en cola no sale, el número queda apagado y no recibe más.
reset role;
set local role service_role;
select public.whatsapp_queue_send(current_setting('test.chat')::uuid, '00000000-0000-0000-0000-0000000b2186', 'esto no sale');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2186', true);
select pg_temp.must_fail(format('select public.whatsapp_web_disconnect(%L)', current_setting('test.number')), 'cajera desconecta');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2185', true);
select public.whatsapp_web_disconnect(current_setting('test.number')::uuid);
reset role;
do $$
begin
  if exists (select 1 from public.whatsapp_messages where status = 'queued') then raise exception 'quedó en cola'; end if;
  if (select status from public.whatsapp_web_state) <> 'baja' then raise exception 'baja'; end if;
  if (public.whatsapp_receive('web-' || current_setting('test.number'), '5491155551234', 'Marta', 'QR.A2', 'text', 'hola?', null, null, null, now())->>'ok')::boolean then
    raise exception 'recibió desconectado';
  end if;
end $$;

-- 5. Volver a conectar usa el mismo número (los chats siguen ahí).
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b2185', true);
do $$
begin
  if public.whatsapp_web_connect(null)::text <> current_setting('test.number') then raise exception 'reconectar creó otro'; end if;
  if (select status from public.whatsapp_web_status()) <> 'pendiente' then raise exception 'reconectar estado'; end if;
end $$;

select 'OK 218' as resultado;
rollback;
