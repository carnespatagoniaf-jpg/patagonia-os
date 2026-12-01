-- 218: WhatsApp por QR (pedido del dueño, 29/11/2026: "más sencillo para la gente").
--
-- Además de la API oficial de Meta (217), un local puede conectar SU WhatsApp (común o Business) escaneando un QR
-- desde el celular, como WhatsApp Web. El celular sigue andando igual; el sistema queda como un dispositivo vinculado.
-- El dueño eligió este camino sabiendo que WhatsApp no lo permite oficialmente y puede bloquear el número.
--
-- Cómo funciona:
--   * Ventas → WhatsApp → "Conectar WhatsApp" (dueño, administrador o encargado): whatsapp_web_connect crea un número
--     provider 'web' (phone_number_id = 'web-<id>') y pide la conexión (estado 'pendiente').
--   * Un programa siempre prendido, el PUENTE (tools/whatsapp-puente, con service_role), ve el pedido, abre la sesión
--     y escribe el QR en whatsapp_web_state. La web lo muestra (whatsapp_web_status, solo quien puede conectar) y se
--     escanea desde WhatsApp → Dispositivos vinculados. Queda 'conectado'.
--   * La sesión (claves de WhatsApp) se guarda en whatsapp_web_auth (solo service_role), así el puente puede reiniciarse
--     o mudarse de PC sin volver a escanear.
--   * Mensajes que entran: el puente llama a whatsapp_receive (217), igual que Meta. Los que se contestan desde el
--     celular entran con whatsapp_phone_sent, así la conversación en el sistema está completa.
--   * Mandar desde el sistema: la Edge Function `whatsapp` deja el mensaje en cola (status 'queued',
--     whatsapp_queue_send) y el puente lo manda. Sin la regla de 24 h de Meta.
--   * "Desconectar": whatsapp_web_disconnect pide la baja; el puente cierra la sesión en WhatsApp y borra las claves.

alter table public.whatsapp_numbers add column if not exists provider text not null default 'meta';
alter table public.whatsapp_numbers drop constraint if exists whatsapp_numbers_provider_check;
alter table public.whatsapp_numbers add constraint whatsapp_numbers_provider_check check (provider in ('meta', 'web'));

-- Adónde mandar en WhatsApp Web (puede ser un @lid, que no es el teléfono). Lo escribe el puente.
alter table public.whatsapp_chats add column if not exists wa_jid text;

alter table public.whatsapp_messages drop constraint if exists whatsapp_messages_status_check;
alter table public.whatsapp_messages add constraint whatsapp_messages_status_check
  check (status in ('queued', 'received', 'sent', 'delivered', 'read', 'failed'));
create index if not exists whatsapp_messages_queued on public.whatsapp_messages (created_at) where status = 'queued';

create table if not exists public.whatsapp_web_state (
  number_id uuid primary key references public.whatsapp_numbers(id) on delete cascade,
  status text not null default 'pendiente' check (status in ('pendiente', 'qr', 'conectado', 'desconectado', 'baja')),
  qr text,
  phone text,
  error text,
  requested_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  bridge_seen_at timestamptz
);

create table if not exists public.whatsapp_web_auth (
  number_id uuid not null references public.whatsapp_numbers(id) on delete cascade,
  key text not null,
  value text not null,
  updated_at timestamptz not null default now(),
  primary key (number_id, key)
);

-- Sin políticas: el QR y las claves no se leen directo. El QR sale por whatsapp_web_status; las claves, solo el puente.
alter table public.whatsapp_web_state enable row level security;
alter table public.whatsapp_web_auth enable row level security;
revoke all on public.whatsapp_web_state from anon, authenticated;
revoke all on public.whatsapp_web_auth from anon, authenticated;

-- Quién puede conectar o desconectar: dueño, administrador o encargado de una empresa con la pantalla.
create or replace function public.whatsapp_web_admin()
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  v_profile := public.whatsapp_profile();
  if v_profile.role not in ('owner', 'admin', 'manager') then
    raise exception 'Solo el dueño, el administrador o el encargado conectan el WhatsApp';
  end if;
  return v_profile;
end;
$$;
revoke all on function public.whatsapp_web_admin() from public, anon, authenticated;

-- Pedir la conexión por QR (o volver a pedirla, si se desconectó). p_branch_id null = lo ven todos los locales.
-- Un encargado solo para su local.
create or replace function public.whatsapp_web_connect(p_branch_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_id uuid;
begin
  v_profile := public.whatsapp_web_admin();
  if p_branch_id is not null and not exists (select 1 from public.branches where id = p_branch_id and company_id = v_profile.company_id) then
    raise exception 'Sucursal inválida';
  end if;
  if v_profile.role = 'manager' and (p_branch_id is null or not public.my_branch_allowed(p_branch_id)) then
    raise exception 'El encargado conecta solo el WhatsApp de su local';
  end if;

  select n.id into v_id from public.whatsapp_numbers n
  where n.company_id = v_profile.company_id and n.provider = 'web' and n.branch_id is not distinct from p_branch_id
  order by n.active desc, n.created_at desc limit 1;

  if v_id is null then
    v_id := gen_random_uuid();
    insert into public.whatsapp_numbers (id, company_id, branch_id, phone_number_id, display_phone, active, provider)
    values (v_id, v_profile.company_id, p_branch_id, 'web-' || v_id::text, '', true, 'web');
  else
    update public.whatsapp_numbers set active = true where id = v_id;
  end if;

  insert into public.whatsapp_web_state (number_id, status, requested_at, updated_at)
  values (v_id, 'pendiente', now(), now())
  on conflict (number_id) do update set
    status = case when whatsapp_web_state.status = 'conectado' then 'conectado' else 'pendiente' end,
    qr = case when whatsapp_web_state.status = 'conectado' then whatsapp_web_state.qr else null end,
    error = null,
    requested_at = now(),
    updated_at = now();

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_profile.company_id, p_branch_id, v_profile.id, 'whatsapp.web_connect', 'whatsapp_numbers', v_id, jsonb_build_object('branch_id', p_branch_id));
  return v_id;
end;
$$;
revoke all on function public.whatsapp_web_connect(uuid) from public, anon;
grant execute on function public.whatsapp_web_connect(uuid) to authenticated;

-- Desconectar: el puente cierra la sesión en WhatsApp y borra las claves. Los chats quedan.
create or replace function public.whatsapp_web_disconnect(p_number_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_number public.whatsapp_numbers%rowtype;
begin
  v_profile := public.whatsapp_web_admin();
  select * into v_number from public.whatsapp_numbers where id = p_number_id and company_id = v_profile.company_id and provider = 'web';
  if v_number.id is null or not public.whatsapp_number_visible(v_number.id) then raise exception 'Número inválido'; end if;
  update public.whatsapp_numbers set active = false where id = v_number.id;
  update public.whatsapp_web_state set status = 'baja', qr = null, updated_at = now() where number_id = v_number.id;
  -- Lo que quedó en cola sin mandar ya no sale.
  update public.whatsapp_messages m set status = 'failed', error = 'Se desconectó el WhatsApp antes de mandarlo'
  from public.whatsapp_chats ch
  where m.chat_id = ch.id and ch.number_id = v_number.id and m.status = 'queued';
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_profile.company_id, v_number.branch_id, v_profile.id, 'whatsapp.web_disconnect', 'whatsapp_numbers', v_number.id, '{}'::jsonb);
end;
$$;
revoke all on function public.whatsapp_web_disconnect(uuid) from public, anon;
grant execute on function public.whatsapp_web_disconnect(uuid) to authenticated;

-- Estado de los WhatsApp por QR de la empresa. El QR solo lo ve quien puede conectar (dueño, administrador, encargado).
create or replace function public.whatsapp_web_status()
returns table (
  number_id uuid, branch_id uuid, branch_name text, active boolean, status text, qr text, phone text, error text,
  updated_at timestamptz, bridge_seen_at timestamptz, can_manage boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_manage boolean;
begin
  v_profile := public.whatsapp_profile();
  v_manage := v_profile.role in ('owner', 'admin', 'manager');
  return query
    select n.id, n.branch_id, b.name, n.active, coalesce(s.status, 'desconectado'),
           case when v_manage and s.status = 'qr' then s.qr else null end,
           s.phone, s.error, s.updated_at, s.bridge_seen_at,
           v_manage and (v_profile.role <> 'manager' or (n.branch_id is not null and public.my_branch_allowed(n.branch_id)))
    from public.whatsapp_numbers n
    left join public.whatsapp_web_state s on s.number_id = n.id
    left join public.branches b on b.id = n.branch_id
    where n.company_id = v_profile.company_id and n.provider = 'web' and public.whatsapp_number_visible(n.id)
      and (n.active or s.status is distinct from 'baja')
    order by n.created_at;
end;
$$;
revoke all on function public.whatsapp_web_status() from public, anon;
grant execute on function public.whatsapp_web_status() to authenticated;

-- Antes de mandar: igual que en la 217, más el proveedor. Por QR no existe la ventana de 24 h.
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
  if not v_number.active then raise exception 'Este número de WhatsApp está desconectado'; end if;
  return jsonb_build_object(
    'chat_id', (c.chat).id,
    'company_id', c.company_id,
    'user_id', c.user_id,
    'provider', v_number.provider,
    'phone_number_id', v_number.phone_number_id,
    'to', (c.chat).wa_id,
    'last_inbound_at', (c.chat).last_inbound_at,
    'window_open', v_number.provider = 'web' or coalesce((c.chat).last_inbound_at > now() - interval '24 hours', false)
  );
end;
$$;
revoke all on function public.whatsapp_prepare_send(uuid) from public, anon;
grant execute on function public.whatsapp_prepare_send(uuid) to authenticated;

-- Mensaje de la caja por QR: queda en cola para el puente (solo la Edge Function, después de whatsapp_prepare_send).
create or replace function public.whatsapp_queue_send(p_chat_id uuid, p_user_id uuid, p_body text)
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
  insert into public.whatsapp_messages (company_id, chat_id, direction, kind, body, status, sent_by)
  values (v_chat.company_id, v_chat.id, 'out', 'text', left(p_body, 4096), 'queued', p_user_id)
  returning id into v_id;
  update public.whatsapp_chats set last_message_at = now(), last_preview = left(p_body, 120), unread = 0 where id = v_chat.id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_chat.company_id, null, p_user_id, 'whatsapp.send', 'whatsapp_messages', v_id,
          jsonb_build_object('chat_id', v_chat.id, 'to', v_chat.wa_id, 'queued', true, 'chars', length(p_body)));
  return v_id;
end;
$$;
revoke all on function public.whatsapp_queue_send(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.whatsapp_queue_send(uuid, uuid, text) to service_role;

-- Lo que se contestó desde el celular (lo ve el puente). Crea contacto y chat si es la primera vez. Repetido = nada.
create or replace function public.whatsapp_phone_sent(
  p_phone_number_id text, p_wa_id text, p_wa_message_id text, p_kind text, p_body text, p_preview text,
  p_media_id text, p_media_mime text, p_sent_at timestamptz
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
  v_wa_id text := regexp_replace(coalesce(p_wa_id, ''), '\D', '', 'g');
  v_at timestamptz := least(coalesce(p_sent_at, now()), now());
  v_preview text := left(coalesce(nullif(p_preview, ''), p_body, ''), 120);
begin
  select * into v_number from public.whatsapp_numbers where phone_number_id = p_phone_number_id and active = true;
  if v_number.id is null then return jsonb_build_object('ok', false, 'reason', 'numero_desconocido'); end if;
  if v_wa_id = '' or p_wa_message_id is null then return jsonb_build_object('ok', false, 'reason', 'sin_datos'); end if;
  if exists (select 1 from public.whatsapp_messages where wa_message_id = p_wa_message_id) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  insert into public.whatsapp_contacts (company_id, wa_id, first_message_at, last_message_at, messages_in)
  values (v_number.company_id, v_wa_id, v_at, v_at, 0)
  on conflict (company_id, wa_id) do update set last_message_at = greatest(whatsapp_contacts.last_message_at, excluded.last_message_at)
  returning id into v_contact_id;

  insert into public.whatsapp_chats (company_id, number_id, contact_id, wa_id, last_message_at, last_preview, unread)
  values (v_number.company_id, v_number.id, v_contact_id, v_wa_id, v_at, v_preview, 0)
  on conflict (number_id, wa_id) do update set
    last_message_at = greatest(whatsapp_chats.last_message_at, excluded.last_message_at),
    last_preview = case when excluded.last_message_at >= whatsapp_chats.last_message_at then excluded.last_preview else whatsapp_chats.last_preview end
  returning id into v_chat_id;

  insert into public.whatsapp_messages (company_id, chat_id, direction, wa_message_id, kind, body, media_id, media_mime, status, created_at)
  values (v_number.company_id, v_chat_id, 'out', p_wa_message_id, coalesce(nullif(left(p_kind, 20), ''), 'text'), left(p_body, 4096),
          nullif(left(p_media_id, 100), ''), nullif(left(p_media_mime, 100), ''), 'sent', v_at)
  on conflict (wa_message_id) do nothing
  returning id into v_message_id;
  return jsonb_build_object('ok', true, 'company_id', v_number.company_id, 'chat_id', v_chat_id, 'message_id', v_message_id);
end;
$$;
revoke all on function public.whatsapp_phone_sent(text, text, text, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.whatsapp_phone_sent(text, text, text, text, text, text, text, text, timestamptz) to service_role;

insert into public.schema_migrations (version) values ('218_whatsapp_qr') on conflict do nothing;
