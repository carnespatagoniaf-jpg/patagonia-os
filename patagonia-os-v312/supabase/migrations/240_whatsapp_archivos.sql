-- 240: WhatsApp, mandar archivos desde la caja (pedido del dueño, 30/11/2026: la lista de precios en PDF, con el
-- diseño "blanca con tu marca", en vez de texto).
--
-- (Número 240 y no 219: 219-234 ya están tomados en otras ramas.)
--
-- La web arma el PDF y se lo pasa a la Edge Function `whatsapp` (acción send_document). La función revisa la sesión
-- con whatsapp_prepare_send, guarda el archivo en el bucket privado whatsapp-media (<empresa>/<chat>/out-<id>.pdf) y lo
-- deja en cola con whatsapp_queue_media. El puente (conexión por QR, 218) lo baja del bucket y lo manda como documento.
-- Por ahora solo con la conexión por QR (la de Meta no se usa).

create or replace function public.whatsapp_queue_media(
  p_chat_id uuid, p_user_id uuid, p_kind text, p_path text, p_mime text, p_body text, p_preview text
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
  if p_kind not in ('document', 'image') then raise exception 'Tipo de archivo inválido'; end if;
  if p_path is null or p_path not like v_chat.company_id::text || '/%' then raise exception 'Archivo inválido'; end if;
  insert into public.whatsapp_messages (company_id, chat_id, direction, kind, body, media_path, media_mime, status, sent_by)
  values (v_chat.company_id, v_chat.id, 'out', p_kind, left(p_body, 1024), left(p_path, 300), left(p_mime, 100), 'queued', p_user_id)
  returning id into v_id;
  update public.whatsapp_chats set last_message_at = now(), last_preview = left(coalesce(nullif(p_preview, ''), p_body, ''), 120), unread = 0
  where id = v_chat.id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_chat.company_id, null, p_user_id, 'whatsapp.send', 'whatsapp_messages', v_id,
          jsonb_build_object('chat_id', v_chat.id, 'to', v_chat.wa_id, 'queued', true, 'kind', p_kind, 'file', p_body));
  return v_id;
end;
$$;
revoke all on function public.whatsapp_queue_media(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_queue_media(uuid, uuid, text, text, text, text, text) to service_role;

insert into public.schema_migrations (version) values ('240_whatsapp_archivos') on conflict do nothing;
