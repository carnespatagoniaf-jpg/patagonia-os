-- 217: WhatsApp en la caja (pedido del dueño, 29/11/2026): los mensajes que le mandan al WhatsApp del local
-- aparecen en el sistema, la cajera contesta desde ahí y puede mandar la lista de precios. Las fotos (y audios, videos
-- y archivos) que manda el cliente se ven en el chat, y cada persona que escribe queda en una base de contactos.
--
-- Pantalla a pedido 'whatsapp' (companies.features, se prende desde el panel de plataforma, "Pantallas a pedido").
--
-- Cómo funciona (API oficial de WhatsApp Cloud de Meta, la misma del resumen diario de la migración 209):
--   * Cada local conecta SU número en la app de Meta de Patagonia. whatsapp_numbers dice de qué empresa (y de qué
--     local, o de todos si branch_id es null) es cada phone_number_id. Lo carga un administrador de plataforma
--     (whatsapp_set_number).
--   * Meta llama a la Edge Function `whatsapp` (sin sesión, firma X-Hub-Signature-256) con cada mensaje que entra y
--     con el estado de los que se mandaron (enviado, entregado, leído, falló). La función llama a whatsapp_receive /
--     whatsapp_status (solo service_role). Si el mensaje trae una foto u otro archivo, la función lo baja de Meta, lo
--     guarda en el bucket privado whatsapp-media (<empresa>/<chat>/<mensaje>.<ext>) y lo anota con whatsapp_set_media.
--   * Para contestar, la web llama a la misma función con la sesión de la persona. La función pregunta a
--     whatsapp_prepare_send (con la sesión: valida empresa, pantalla, rol y local), manda por Meta y anota el mensaje
--     con whatsapp_record_sent (service_role).
--   * Regla de Meta: solo se puede escribir texto libre dentro de las 24 h siguientes al último mensaje del cliente.
--     whatsapp_prepare_send lo avisa (window_open) y la web no deja escribir fuera de esa ventana.
--   * Contactos: una fila por teléfono y empresa (whatsapp_contacts), con el nombre que tiene en WhatsApp, el nombre que
--     le pone el local, notas y, si corresponde, el cliente de Clientes. Al primer mensaje se vincula solo con el
--     cliente que tenga ese mismo teléfono (si hay uno solo).
--
-- Lectura: RLS por empresa + restrictiva con la pantalla prendida + que la persona pueda ver ese número (los números
-- de otro local no los ve la caja). Escritura: solo las funciones de abajo (regla de la migración 175).

create table if not exists public.whatsapp_numbers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid references public.branches(id),
  phone_number_id text not null unique,
  display_phone text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists whatsapp_numbers_company on public.whatsapp_numbers (company_id);

create table if not exists public.whatsapp_contacts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  wa_id text not null,
  profile_name text,
  saved_name text,
  notes text,
  customer_id uuid references public.customers(id) on delete set null,
  first_message_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  messages_in integer not null default 0,
  unique (company_id, wa_id)
);

create table if not exists public.whatsapp_chats (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  number_id uuid not null references public.whatsapp_numbers(id),
  contact_id uuid not null references public.whatsapp_contacts(id),
  wa_id text not null,
  last_message_at timestamptz not null default now(),
  last_inbound_at timestamptz,
  last_preview text,
  unread integer not null default 0,
  created_at timestamptz not null default now(),
  unique (number_id, wa_id)
);
create index if not exists whatsapp_chats_list on public.whatsapp_chats (company_id, last_message_at desc);
create index if not exists whatsapp_chats_contact on public.whatsapp_chats (contact_id);

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  chat_id uuid not null references public.whatsapp_chats(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  wa_message_id text unique,
  kind text not null default 'text',
  body text,
  media_id text,
  media_mime text,
  media_path text,
  status text not null default 'received' check (status in ('received', 'sent', 'delivered', 'read', 'failed')),
  error text,
  sent_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists whatsapp_messages_chat on public.whatsapp_messages (chat_id, created_at);
create index if not exists whatsapp_messages_media on public.whatsapp_messages (media_path) where media_path is not null;

create or replace function public.whatsapp_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select 'whatsapp' = any(c.features) from public.companies c where c.id = public.current_company_id()), false);
$$;
revoke all on function public.whatsapp_enabled() from public, anon;
grant execute on function public.whatsapp_enabled() to authenticated;

-- ¿La persona que llama puede usar este número? Dueño/administrador: todos los de su empresa. Encargado y caja: los
-- de todos los locales (branch_id null) y los de un local donde puede trabajar.
create or replace function public.whatsapp_number_visible(p_number_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.whatsapp_numbers n
    join public.profiles p on p.id = auth.uid() and p.active = true and p.company_id = n.company_id
    where n.id = p_number_id
      and p.role in ('owner', 'admin', 'manager', 'cashier')
      and (n.branch_id is null or public.my_branch_allowed(n.branch_id))
  );
$$;
revoke all on function public.whatsapp_number_visible(uuid) from public, anon;
grant execute on function public.whatsapp_number_visible(uuid) to authenticated;

-- Un contacto se ve si la persona ve alguno de sus chats.
create or replace function public.whatsapp_contact_visible(p_contact_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.whatsapp_chats ch where ch.contact_id = p_contact_id and public.whatsapp_number_visible(ch.number_id));
$$;
revoke all on function public.whatsapp_contact_visible(uuid) from public, anon;
grant execute on function public.whatsapp_contact_visible(uuid) to authenticated;

alter table public.whatsapp_numbers enable row level security;
alter table public.whatsapp_contacts enable row level security;
alter table public.whatsapp_chats enable row level security;
alter table public.whatsapp_messages enable row level security;

drop policy if exists whatsapp_numbers_read on public.whatsapp_numbers;
create policy whatsapp_numbers_read on public.whatsapp_numbers
  for select to authenticated using (company_id = public.current_company_id() and public.whatsapp_number_visible(id));
drop policy if exists whatsapp_numbers_feature on public.whatsapp_numbers;
create policy whatsapp_numbers_feature on public.whatsapp_numbers
  as restrictive for select to authenticated using (public.whatsapp_enabled());

drop policy if exists whatsapp_contacts_read on public.whatsapp_contacts;
create policy whatsapp_contacts_read on public.whatsapp_contacts
  for select to authenticated using (company_id = public.current_company_id() and public.whatsapp_contact_visible(id));
drop policy if exists whatsapp_contacts_feature on public.whatsapp_contacts;
create policy whatsapp_contacts_feature on public.whatsapp_contacts
  as restrictive for select to authenticated using (public.whatsapp_enabled());

drop policy if exists whatsapp_chats_read on public.whatsapp_chats;
create policy whatsapp_chats_read on public.whatsapp_chats
  for select to authenticated using (company_id = public.current_company_id() and public.whatsapp_number_visible(number_id));
drop policy if exists whatsapp_chats_feature on public.whatsapp_chats;
create policy whatsapp_chats_feature on public.whatsapp_chats
  as restrictive for select to authenticated using (public.whatsapp_enabled());

drop policy if exists whatsapp_messages_read on public.whatsapp_messages;
create policy whatsapp_messages_read on public.whatsapp_messages
  for select to authenticated using (
    company_id = public.current_company_id()
    and exists (select 1 from public.whatsapp_chats ch where ch.id = chat_id and public.whatsapp_number_visible(ch.number_id))
  );
drop policy if exists whatsapp_messages_feature on public.whatsapp_messages;
create policy whatsapp_messages_feature on public.whatsapp_messages
  as restrictive for select to authenticated using (public.whatsapp_enabled());
-- Sin políticas de escritura: solo las funciones de abajo.

drop trigger if exists zz_accountant_readonly on public.whatsapp_contacts;
create trigger zz_accountant_readonly before insert or update or delete on public.whatsapp_contacts
  for each statement execute function public.accountant_readonly_guard();
drop trigger if exists zz_accountant_readonly on public.whatsapp_chats;
create trigger zz_accountant_readonly before insert or update or delete on public.whatsapp_chats
  for each statement execute function public.accountant_readonly_guard();
drop trigger if exists zz_accountant_readonly on public.whatsapp_messages;
create trigger zz_accountant_readonly before insert or update or delete on public.whatsapp_messages
  for each statement execute function public.accountant_readonly_guard();

-- Fotos, audios, videos y archivos que mandan los clientes. Privado: la web pide un link firmado, y solo para un
-- archivo de un mensaje que la persona puede ver (la consulta a whatsapp_messages pasa por su RLS). Lo sube la Edge
-- Function con service_role.
insert into storage.buckets (id, name, public, file_size_limit)
values ('whatsapp-media', 'whatsapp-media', false, 16777216)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists whatsapp_media_read on storage.objects;
create policy whatsapp_media_read on storage.objects for select to authenticated
  using (
    bucket_id = 'whatsapp-media'
    and (storage.foldername(name))[1] = public.current_company_id()::text
    and exists (select 1 from public.whatsapp_messages m where m.media_path = storage.objects.name)
  );

-- Quién llama desde la web: perfil activo, empresa con la pantalla y rol.
create or replace function public.whatsapp_profile()
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  select * into v_profile from public.profiles where id = auth.uid() and active = true;
  if v_profile.id is null then raise exception 'Perfil inválido'; end if;
  if v_profile.role not in ('owner', 'admin', 'manager', 'cashier') then
    raise exception 'No tenés permiso para WhatsApp';
  end if;
  if not exists (select 1 from public.companies c where c.id = v_profile.company_id and 'whatsapp' = any(c.features)) then
    raise exception 'La pantalla WhatsApp no está prendida para tu empresa';
  end if;
  return v_profile;
end;
$$;
revoke all on function public.whatsapp_profile() from public, anon, authenticated;

-- Además, que pueda ver el número del chat.
create or replace function public.whatsapp_caller(p_chat_id uuid, out company_id uuid, out user_id uuid, out chat public.whatsapp_chats)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  v_profile := public.whatsapp_profile();
  select * into chat from public.whatsapp_chats ch where ch.id = p_chat_id and ch.company_id = v_profile.company_id;
  if chat.id is null or not public.whatsapp_number_visible(chat.number_id) then
    raise exception 'Chat inválido';
  end if;
  company_id := v_profile.company_id;
  user_id := v_profile.id;
end;
$$;
revoke all on function public.whatsapp_caller(uuid) from public, anon, authenticated;

-- La cajera abrió el chat: ya no hay mensajes sin leer.
create or replace function public.whatsapp_mark_read(p_chat_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
begin
  select * into c from public.whatsapp_caller(p_chat_id);
  update public.whatsapp_chats set unread = 0 where id = p_chat_id and unread <> 0;
end;
$$;
revoke all on function public.whatsapp_mark_read(uuid) from public, anon;
grant execute on function public.whatsapp_mark_read(uuid) to authenticated;

-- Guardar el contacto: nombre que le pone el local, notas y cliente de Clientes (null = sin vincular).
create or replace function public.whatsapp_save_contact(p_contact_id uuid, p_name text, p_notes text, p_customer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_contact public.whatsapp_contacts%rowtype;
begin
  v_profile := public.whatsapp_profile();
  select * into v_contact from public.whatsapp_contacts where id = p_contact_id and company_id = v_profile.company_id;
  if v_contact.id is null or not public.whatsapp_contact_visible(v_contact.id) then raise exception 'Contacto inválido'; end if;
  if p_customer_id is not null and not exists (select 1 from public.customers where id = p_customer_id and company_id = v_profile.company_id) then
    raise exception 'Cliente inválido';
  end if;
  update public.whatsapp_contacts set
    saved_name = nullif(left(btrim(coalesce(p_name, '')), 80), ''),
    notes = nullif(left(btrim(coalesce(p_notes, '')), 500), ''),
    customer_id = p_customer_id
  where id = v_contact.id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_profile.company_id, null, v_profile.id, 'whatsapp.contact', 'whatsapp_contacts', v_contact.id,
          jsonb_build_object('name', v_contact.saved_name, 'notes', v_contact.notes, 'customer_id', v_contact.customer_id),
          jsonb_build_object('name', p_name, 'notes', p_notes, 'customer_id', p_customer_id));
end;
$$;
revoke all on function public.whatsapp_save_contact(uuid, text, text, uuid) from public, anon;
grant execute on function public.whatsapp_save_contact(uuid, text, text, uuid) to authenticated;

-- Antes de mandar (la llama la Edge Function con la sesión de la persona): a qué número y desde qué número, y si
-- todavía está abierta la ventana de 24 h de Meta.
create or replace function public.whatsapp_prepare_send(p_chat_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_number public.whatsapp_numbers%rowtype;
begin
  select * into c from public.whatsapp_caller(p_chat_id);
  select * into v_number from public.whatsapp_numbers where id = (c.chat).number_id;
  if not v_number.active then raise exception 'Este número de WhatsApp está apagado'; end if;
  return jsonb_build_object(
    'chat_id', (c.chat).id,
    'company_id', c.company_id,
    'user_id', c.user_id,
    'phone_number_id', v_number.phone_number_id,
    'to', (c.chat).wa_id,
    'last_inbound_at', (c.chat).last_inbound_at,
    'window_open', coalesce((c.chat).last_inbound_at > now() - interval '24 hours', false)
  );
end;
$$;
revoke all on function public.whatsapp_prepare_send(uuid) from public, anon;
grant execute on function public.whatsapp_prepare_send(uuid) to authenticated;

-- Mensaje que entra (solo la Edge Function, con service_role). Repetido (Meta reintenta) = no hace nada.
-- p_body = el texto o el epígrafe de la foto; p_preview = lo que se ve en la lista ("Mandó una foto: …").
create or replace function public.whatsapp_receive(
  p_phone_number_id text, p_wa_id text, p_contact_name text, p_wa_message_id text, p_kind text, p_body text,
  p_preview text, p_media_id text, p_media_mime text, p_sent_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_number public.whatsapp_numbers%rowtype;
  v_contact_id uuid;
  v_chat_id uuid;
  v_message_id uuid;
  v_new_contact boolean;
  v_customer uuid;
  v_wa_id text := regexp_replace(coalesce(p_wa_id, ''), '\D', '', 'g');
  v_at timestamptz := least(coalesce(p_sent_at, now()), now());
  v_body text := left(p_body, 4096);
  v_preview text := left(coalesce(nullif(p_preview, ''), p_body, ''), 120);
  v_kind text := coalesce(nullif(left(p_kind, 20), ''), 'text');
  v_name text := nullif(left(btrim(coalesce(p_contact_name, '')), 80), '');
begin
  select * into v_number from public.whatsapp_numbers where phone_number_id = p_phone_number_id and active = true;
  if v_number.id is null then return jsonb_build_object('ok', false, 'reason', 'numero_desconocido'); end if;
  if v_wa_id = '' then return jsonb_build_object('ok', false, 'reason', 'sin_remitente'); end if;
  if p_wa_message_id is not null and exists (select 1 from public.whatsapp_messages where wa_message_id = p_wa_message_id) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  insert into public.whatsapp_contacts (company_id, wa_id, profile_name, first_message_at, last_message_at, messages_in)
  values (v_number.company_id, v_wa_id, v_name, v_at, v_at, 1)
  on conflict (company_id, wa_id) do update set
    profile_name = coalesce(excluded.profile_name, whatsapp_contacts.profile_name),
    last_message_at = greatest(whatsapp_contacts.last_message_at, excluded.last_message_at),
    messages_in = whatsapp_contacts.messages_in + 1
  returning id, (xmax = 0) into v_contact_id, v_new_contact;

  -- Contacto nuevo: se vincula solo con el cliente de Clientes que tenga el mismo celular (últimos 10 números),
  -- si hay exactamente uno.
  if v_new_contact and length(v_wa_id) >= 10 then
    select min(cu.id::text)::uuid into v_customer
    from public.customers cu
    where cu.company_id = v_number.company_id and cu.active
      and length(regexp_replace(coalesce(cu.phone, ''), '\D', '', 'g')) >= 10
      and right(regexp_replace(cu.phone, '\D', '', 'g'), 10) = right(v_wa_id, 10)
    having count(*) = 1;
    if v_customer is not null then
      update public.whatsapp_contacts set customer_id = v_customer where id = v_contact_id;
    end if;
  end if;

  insert into public.whatsapp_chats (company_id, number_id, contact_id, wa_id, last_message_at, last_inbound_at, last_preview, unread)
  values (v_number.company_id, v_number.id, v_contact_id, v_wa_id, v_at, v_at, v_preview, 1)
  on conflict (number_id, wa_id) do update set
    last_message_at = greatest(whatsapp_chats.last_message_at, excluded.last_message_at),
    last_inbound_at = greatest(coalesce(whatsapp_chats.last_inbound_at, excluded.last_inbound_at), excluded.last_inbound_at),
    last_preview = excluded.last_preview,
    unread = whatsapp_chats.unread + 1
  returning id into v_chat_id;

  insert into public.whatsapp_messages (company_id, chat_id, direction, wa_message_id, kind, body, media_id, media_mime, status, created_at)
  values (v_number.company_id, v_chat_id, 'in', p_wa_message_id, v_kind, v_body,
          nullif(left(p_media_id, 100), ''), nullif(left(p_media_mime, 100), ''), 'received', v_at)
  returning id into v_message_id;
  return jsonb_build_object('ok', true, 'company_id', v_number.company_id, 'chat_id', v_chat_id, 'message_id', v_message_id);
end;
$$;
revoke all on function public.whatsapp_receive(text, text, text, text, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.whatsapp_receive(text, text, text, text, text, text, text, text, text, timestamptz) to service_role;

-- La Edge Function ya guardó el archivo del mensaje en el bucket.
create or replace function public.whatsapp_set_media(p_message_id uuid, p_path text, p_mime text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.whatsapp_messages set media_path = left(p_path, 300), media_mime = coalesce(nullif(left(p_mime, 100), ''), media_mime)
  where id = p_message_id and p_path like company_id::text || '/%';
end;
$$;
revoke all on function public.whatsapp_set_media(uuid, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_set_media(uuid, text, text) to service_role;

-- Estado de un mensaje mandado (enviado → entregado → leído, o falló). Nunca vuelve para atrás.
create or replace function public.whatsapp_status(p_wa_message_id text, p_status text, p_error text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then return; end if;
  update public.whatsapp_messages m set
    status = p_status,
    error = case when p_status = 'failed' then left(p_error, 300) else m.error end
  where m.wa_message_id = p_wa_message_id and m.direction = 'out'
    and (p_status = 'failed'
         or array_position(array['sent', 'delivered', 'read'], p_status) > coalesce(array_position(array['sent', 'delivered', 'read'], m.status), 0));
end;
$$;
revoke all on function public.whatsapp_status(text, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_status(text, text, text) to service_role;

-- Mensaje que mandó la caja (lo anota la Edge Function después de llamar a Meta, salió bien o mal).
create or replace function public.whatsapp_record_sent(
  p_chat_id uuid, p_user_id uuid, p_wa_message_id text, p_body text, p_ok boolean, p_error text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chat public.whatsapp_chats%rowtype;
  v_id uuid;
begin
  select * into v_chat from public.whatsapp_chats where id = p_chat_id;
  if v_chat.id is null then raise exception 'Chat inválido'; end if;
  insert into public.whatsapp_messages (company_id, chat_id, direction, wa_message_id, kind, body, status, error, sent_by)
  values (v_chat.company_id, v_chat.id, 'out', p_wa_message_id, 'text', left(p_body, 4096),
          case when p_ok then 'sent' else 'failed' end, case when p_ok then null else left(p_error, 300) end, p_user_id)
  returning id into v_id;
  if p_ok then
    update public.whatsapp_chats set last_message_at = now(), last_preview = left(p_body, 120), unread = 0 where id = v_chat.id;
  end if;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_chat.company_id, null, p_user_id, 'whatsapp.send', 'whatsapp_messages', v_id,
          jsonb_build_object('chat_id', v_chat.id, 'to', v_chat.wa_id, 'ok', p_ok, 'chars', length(p_body)));
  return v_id;
end;
$$;
revoke all on function public.whatsapp_record_sent(uuid, uuid, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.whatsapp_record_sent(uuid, uuid, text, text, boolean, text) to service_role;

-- Conectar (o apagar) el número de un local. Solo administradores de plataforma.
create or replace function public.whatsapp_set_number(
  p_company_id uuid, p_phone_number_id text, p_display_phone text, p_branch_id uuid, p_active boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_phone_id text := btrim(coalesce(p_phone_number_id, ''));
begin
  if not public.am_i_platform_admin() then raise exception 'Solo administradores de plataforma'; end if;
  if v_phone_id !~ '^\d{5,30}$' then raise exception 'El id del número de Meta son solo números'; end if;
  if not exists (select 1 from public.companies where id = p_company_id) then raise exception 'Empresa inválida'; end if;
  if p_branch_id is not null and not exists (select 1 from public.branches where id = p_branch_id and company_id = p_company_id) then
    raise exception 'Sucursal inválida';
  end if;
  if exists (select 1 from public.whatsapp_numbers where phone_number_id = v_phone_id and company_id <> p_company_id) then
    raise exception 'Ese número ya está conectado a otra empresa';
  end if;
  insert into public.whatsapp_numbers (company_id, branch_id, phone_number_id, display_phone, active)
  values (p_company_id, p_branch_id, v_phone_id, left(btrim(coalesce(p_display_phone, '')), 30), coalesce(p_active, true))
  on conflict (phone_number_id) do update set
    branch_id = excluded.branch_id,
    display_phone = case when excluded.display_phone = '' then whatsapp_numbers.display_phone else excluded.display_phone end,
    active = excluded.active
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.whatsapp_set_number(uuid, text, text, uuid, boolean) from public, anon;
grant execute on function public.whatsapp_set_number(uuid, text, text, uuid, boolean) to authenticated;

-- La clave nueva en la lista de set_company_feature, inyectada en la definición viva (como la 211 y la 214): se agrega
-- al lado de 'freezer' (la 214), porque lo que viene después cambia según la base (staging ya tiene 'balanzas_v2').
do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''whatsapp''' in v_def) > 0 then return; end if;
  if position('''freezer''' in v_def) = 0 then
    raise exception 'set_company_feature no tiene la lista esperada';
  end if;
  execute regexp_replace(v_def, '''freezer''', '''freezer'', ''whatsapp''');
end
$mig$;

insert into public.schema_migrations (version) values ('217_whatsapp_caja') on conflict do nothing;
