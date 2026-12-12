-- Pruebas de la migración 217 (WhatsApp en la caja: mensajes que entran, contestar, estados, quién ve qué).
-- Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, features) values
  ('00000000-0000-0000-0000-0000000a2171', 'Carnicería 217', 99217, array['whatsapp']),
  ('00000000-0000-0000-0000-0000000a2172', 'Otra 217', 99218, '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000a217a', '00000000-0000-0000-0000-0000000a2171', 'Centro'),
  ('00000000-0000-0000-0000-0000000a217b', '00000000-0000-0000-0000-0000000a2171', 'Norte'),
  ('00000000-0000-0000-0000-0000000a217f', '00000000-0000-0000-0000-0000000a2172', 'Única');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000a2175', 'duenio@217'), ('00000000-0000-0000-0000-0000000a2176', 'cajera@217'),
  ('00000000-0000-0000-0000-0000000a2177', 'cajera-norte@217'), ('00000000-0000-0000-0000-0000000a2178', 'otro@217'),
  ('00000000-0000-0000-0000-0000000a2179', 'plataforma@217'), ('00000000-0000-0000-0000-0000000a217c', 'contador@217');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000a2175', '00000000-0000-0000-0000-0000000a2171', '00000000-0000-0000-0000-0000000a217a', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000a2176', '00000000-0000-0000-0000-0000000a2171', '00000000-0000-0000-0000-0000000a217a', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000a2177', '00000000-0000-0000-0000-0000000a2171', '00000000-0000-0000-0000-0000000a217b', 'Cajera Norte', 'cashier'),
  ('00000000-0000-0000-0000-0000000a2178', '00000000-0000-0000-0000-0000000a2172', '00000000-0000-0000-0000-0000000a217f', 'Otro', 'owner'),
  ('00000000-0000-0000-0000-0000000a217c', '00000000-0000-0000-0000-0000000a2171', '00000000-0000-0000-0000-0000000a217a', 'Contador', 'accountant');
insert into platform_admins (user_id) values ('00000000-0000-0000-0000-0000000a2179');
-- Marta es clienta (con el celular escrito a mano); dos clientes con el mismo teléfono no se vinculan solos.
insert into customers (id, company_id, branch_id, name, phone) values
  ('00000000-0000-0000-0000-0000000a21c1', '00000000-0000-0000-0000-0000000a2171', '00000000-0000-0000-0000-0000000a217a', 'Marta Gómez', '11 5555-1234'),
  ('00000000-0000-0000-0000-0000000a21c2', '00000000-0000-0000-0000-0000000a2171', '00000000-0000-0000-0000-0000000a217a', 'Pedro', '011 4444-0000'),
  ('00000000-0000-0000-0000-0000000a21c3', '00000000-0000-0000-0000-0000000a2171', '00000000-0000-0000-0000-0000000a217a', 'Pedro bis', '1144440000'),
  ('00000000-0000-0000-0000-0000000a21c9', '00000000-0000-0000-0000-0000000a2172', '00000000-0000-0000-0000-0000000a217f', 'De otra empresa', null);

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

-- 1. Solo plataforma conecta números. El de Centro es del local; uno ajeno no se puede robar.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2175', true);
select pg_temp.must_fail($q$select public.whatsapp_set_number('00000000-0000-0000-0000-0000000a2171', '1112223334445', '+54 9 11 0000-0000', null, true)$q$, 'dueño conecta');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2179', true);
select public.whatsapp_set_number('00000000-0000-0000-0000-0000000a2171', '1112223334445', '+54 9 11 0000-0000', '00000000-0000-0000-0000-0000000a217a', true);
select pg_temp.must_fail($q$select public.whatsapp_set_number('00000000-0000-0000-0000-0000000a2172', '1112223334445', '', null, true)$q$, 'número de otra empresa');
select pg_temp.must_fail($q$select public.whatsapp_set_number('00000000-0000-0000-0000-0000000a2171', 'abc', '', null, true)$q$, 'id con letras');

-- 2. Entran dos mensajes del mismo cliente (uno repetido por Meta) y uno a un número desconocido.
reset role;
set local role service_role;
do $$
declare r jsonb;
begin
  r := public.whatsapp_receive('1112223334445', '5491155551234', 'Marta', 'wamid.A1', 'text', '¿Tenés vacío hoy?', null, null, null, now() - interval '2 hours');
  if not (r->>'ok')::boolean then raise exception 'recibir: %', r; end if;
  r := public.whatsapp_receive('1112223334445', '+54 9 11 5555-1234', null, 'wamid.A2', 'image', 'este corte', 'Mandó una foto: este corte', 'MEDIA1', 'image/jpeg', now() - interval '1 hour');
  -- La función guarda la foto en <empresa>/... ; un camino de otra empresa no se acepta.
  perform public.whatsapp_set_media((r->>'message_id')::uuid, '00000000-0000-0000-0000-0000000a2172/x/y.jpg', 'image/jpeg');
  if (select media_path from public.whatsapp_messages where wa_message_id = 'wamid.A2') is not null then raise exception 'camino ajeno'; end if;
  perform public.whatsapp_set_media((r->>'message_id')::uuid, (r->>'company_id') || '/' || (r->>'chat_id') || '/' || (r->>'message_id') || '.jpg', 'image/jpeg');
  if (select media_path from public.whatsapp_messages where wa_message_id = 'wamid.A2') is null then raise exception 'foto sin guardar'; end if;
  if (select last_preview from public.whatsapp_chats) <> 'Mandó una foto: este corte' then raise exception 'vista previa de la foto'; end if;
  r := public.whatsapp_receive('1112223334445', '5491155551234', 'Marta', 'wamid.A2', 'text', '¿A cuánto?', null, null, null, now() - interval '1 hour');
  if not (r->>'duplicate')::boolean then raise exception 'repetido: %', r; end if;
  r := public.whatsapp_receive('999', '5491100000000', 'X', 'wamid.Z', 'text', 'hola', null, null, null, now());
  if (r->>'ok')::boolean then raise exception 'número desconocido entró'; end if;
  if (select count(*) from public.whatsapp_chats) <> 1 then raise exception 'tenía que haber un chat'; end if;
  if (select unread from public.whatsapp_chats) <> 2 then raise exception 'sin leer: %', (select unread from public.whatsapp_chats); end if;
  -- Un solo contacto, con el nombre de WhatsApp, 2 mensajes y vinculado solo a la clienta Marta (mismo celular).
  if (select count(*) from public.whatsapp_contacts) <> 1 then raise exception 'contactos'; end if;
  if (select profile_name from public.whatsapp_contacts) <> 'Marta' then raise exception 'el nombre se perdió'; end if;
  if (select messages_in from public.whatsapp_contacts) <> 2 then raise exception 'mensajes del contacto'; end if;
  if (select customer_id from public.whatsapp_contacts) is distinct from '00000000-0000-0000-0000-0000000a21c1' then
    raise exception 'no se vinculó con la clienta';
  end if;
  -- Pedro: dos clientes con ese teléfono, no se elige ninguno.
  perform public.whatsapp_receive('1112223334445', '5491144440000', 'Pedro', 'wamid.P1', 'text', 'hola', null, null, null, now());
  if (select customer_id from public.whatsapp_contacts where wa_id = '5491144440000') is not null then raise exception 'vinculó con dos posibles'; end if;
end $$;

-- 3. La cajera de Centro ve el chat y lo marca leído; la de Norte, el contador y otra empresa no lo ven.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2176', true);
do $$
declare v_chat uuid; r jsonb;
begin
  select id into v_chat from public.whatsapp_chats where wa_id = '5491155551234';
  if v_chat is null then raise exception 'la cajera no ve el chat'; end if;
  if (select count(*) from public.whatsapp_messages) <> 3 then raise exception 'mensajes'; end if;
  perform public.whatsapp_mark_read(v_chat);
  if (select unread from public.whatsapp_chats where id = v_chat) <> 0 then raise exception 'no quedó leído'; end if;
  r := public.whatsapp_prepare_send(v_chat);
  if r->>'to' <> '5491155551234' or r->>'phone_number_id' <> '1112223334445' or not (r->>'window_open')::boolean then
    raise exception 'preparar: %', r;
  end if;
end $$;
select pg_temp.must_fail($q$update public.whatsapp_chats set unread = 9$q$, 'escribir la tabla');

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2177', true);
do $$
begin
  if exists (select 1 from public.whatsapp_chats) or exists (select 1 from public.whatsapp_messages) then
    raise exception 'la cajera de Norte ve el WhatsApp de Centro';
  end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a217c', true);
do $$
begin
  if exists (select 1 from public.whatsapp_chats) then raise exception 'el contador ve los chats'; end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2178', true);
do $$
declare v_chat uuid;
begin
  if exists (select 1 from public.whatsapp_chats) then raise exception 'otra empresa ve los chats'; end if;
  reset role;
  select id into v_chat from public.whatsapp_chats where wa_id = '5491155551234';
  set local role authenticated;
  perform pg_temp.must_fail(format('select public.whatsapp_prepare_send(%L)', v_chat), 'otra empresa manda');
end $$;

-- 4. La web no puede anotar mensajes ni estados (solo la Edge Function).
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2176', true);
select pg_temp.must_fail($q$select public.whatsapp_receive('1112223334445', '5491155551234', 'x', 'wamid.F', 'text', 'falso', null, null, null, now())$q$, 'recibir desde la web');
select pg_temp.must_fail($q$select public.whatsapp_set_media(gen_random_uuid(), 'x', 'image/jpeg')$q$, 'foto desde la web');
select pg_temp.must_fail($q$select public.whatsapp_status('wamid.A1', 'read', null)$q$, 'estado desde la web');

-- 5. Mandar: queda anotado, después entregado y leído; un "entregado" que llega tarde no lo vuelve atrás.
reset role;
set local role service_role;
do $$
declare v_chat uuid; v_msg uuid;
begin
  select id into v_chat from public.whatsapp_chats where wa_id = '5491155551234';
  v_msg := public.whatsapp_record_sent(v_chat, '00000000-0000-0000-0000-0000000a2176', 'wamid.OUT1', 'Vacío $14.900 el kg', true, null);
  perform public.whatsapp_status('wamid.OUT1', 'read', null);
  perform public.whatsapp_status('wamid.OUT1', 'delivered', null);
  if (select status from public.whatsapp_messages where id = v_msg) <> 'read' then raise exception 'estado volvió atrás'; end if;
  perform public.whatsapp_record_sent(v_chat, '00000000-0000-0000-0000-0000000a2176', null, 'otro', false, 'Meta respondió 400');
  if (select count(*) from public.whatsapp_messages where direction = 'out' and status = 'failed') <> 1 then raise exception 'fallido'; end if;
  if (select last_preview from public.whatsapp_chats where id = v_chat) <> 'Vacío $14.900 el kg' then raise exception 'el fallido cambió la vista previa'; end if;
  if not exists (select 1 from public.audit_log where action = 'whatsapp.send' and entity_id = v_msg::text) then raise exception 'auditoría'; end if;
end $$;

-- 6. Pasadas 24 h del último mensaje del cliente, la ventana está cerrada.
reset role;
update public.whatsapp_chats set last_inbound_at = now() - interval '25 hours' where wa_id = '5491155551234';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2176', true);
do $$
begin
  if (public.whatsapp_prepare_send((select id from public.whatsapp_chats where wa_id = '5491155551234'))->>'window_open')::boolean then
    raise exception 'la ventana tendría que estar cerrada';
  end if;
end $$;

-- 7. Contactos: la cajera le pone nombre y notas y lo desvincula; no puede vincular un cliente de otra empresa.
--    La de Norte no ve los contactos de Centro.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2176', true);
do $$
declare v_contact uuid;
begin
  select id into v_contact from public.whatsapp_contacts where wa_id = '5491155551234';
  if v_contact is null then raise exception 'la cajera no ve el contacto'; end if;
  perform public.whatsapp_save_contact(v_contact, '  Marta (la de los sábados) ', 'Pide vacío', null);
  if (select saved_name from public.whatsapp_contacts where id = v_contact) <> 'Marta (la de los sábados)' then raise exception 'nombre'; end if;
  if (select customer_id from public.whatsapp_contacts where id = v_contact) is not null then raise exception 'desvincular'; end if;
  perform public.whatsapp_save_contact(v_contact, 'Marta', null, '00000000-0000-0000-0000-0000000a21c1');
  perform pg_temp.must_fail(format('select public.whatsapp_save_contact(%L, %L, null, %L)', v_contact, 'x', '00000000-0000-0000-0000-0000000a21c9'), 'cliente ajeno');
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2177', true);
do $$
begin
  if exists (select 1 from public.whatsapp_contacts) then raise exception 'la de Norte ve los contactos'; end if;
end $$;

-- 8. Las fotos: la cajera de Centro puede leer el archivo; la de Norte y otra empresa no.
reset role;
-- En Supabase el rol authenticated ya puede leer storage.objects (la política decide qué filas); en la base de
-- prueba del CI (supabase-stub.sql) no, así que se le da acá. La transacción se deshace al final.
grant select on storage.objects to authenticated;
insert into storage.objects (bucket_id, name)
select 'whatsapp-media', media_path from public.whatsapp_messages where media_path is not null;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2176', true);
do $$
begin
  if not exists (select 1 from storage.objects where bucket_id = 'whatsapp-media') then raise exception 'la cajera no ve la foto'; end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2177', true);
do $$
begin
  if exists (select 1 from storage.objects where bucket_id = 'whatsapp-media') then raise exception 'la de Norte ve la foto'; end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a2178', true);
do $$
begin
  if exists (select 1 from storage.objects where bucket_id = 'whatsapp-media') then raise exception 'otra empresa ve la foto'; end if;
end $$;

-- 9. La clave está en la lista del panel de plataforma.
reset role;
do $$
begin
  if position('''whatsapp''' in pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure)) = 0 then
    raise exception 'falta whatsapp en set_company_feature';
  end if;
end $$;

select 'OK 217' as resultado;
rollback;
