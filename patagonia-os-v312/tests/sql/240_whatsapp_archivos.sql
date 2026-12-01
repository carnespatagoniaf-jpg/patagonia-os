-- Pruebas de la migración 240 (mandar un archivo por WhatsApp: queda en cola con el archivo). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, features) values
  ('00000000-0000-0000-0000-0000000c2401', 'Carnicería 240', 99240, array['whatsapp']),
  ('00000000-0000-0000-0000-0000000c2402', 'Otra 240', 99241, array['whatsapp']);
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000c240a', '00000000-0000-0000-0000-0000000c2401', 'Centro');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000c2406', 'cajera@240');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000c2406', '00000000-0000-0000-0000-0000000c2401', '00000000-0000-0000-0000-0000000c240a', 'Cajera', 'cashier');
insert into whatsapp_numbers (id, company_id, phone_number_id, display_phone, provider) values
  ('00000000-0000-0000-0000-0000000c2409', '00000000-0000-0000-0000-0000000c2401', 'web-240', '+54 9 11 0000-0240', 'web');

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

set local role service_role;
do $$
declare r jsonb; v_msg uuid; v_chat uuid;
begin
  r := public.whatsapp_receive('web-240', '5491155551234', 'Marta', 'A240', 'text', 'pasame los precios', null, null, null, now());
  v_chat := (r->>'chat_id')::uuid;
  v_msg := public.whatsapp_queue_media(v_chat, '00000000-0000-0000-0000-0000000c2406', 'document',
    '00000000-0000-0000-0000-0000000c2401/' || v_chat || '/out-1.pdf', 'application/pdf',
    'Lista de precios - Carnes - 30-11-2026.pdf', 'Lista de precios (PDF)');
  if (select status || kind || media_mime from public.whatsapp_messages where id = v_msg) <> 'queueddocumentapplication/pdf' then
    raise exception 'cola del archivo';
  end if;
  if (select last_preview from public.whatsapp_chats where id = v_chat) <> 'Lista de precios (PDF)' then raise exception 'vista previa'; end if;
  -- Un archivo de otra empresa o un tipo raro no se acepta.
  perform pg_temp.must_fail(format('select public.whatsapp_queue_media(%L, null, %L, %L, %L, %L, null)', v_chat, 'document',
    '00000000-0000-0000-0000-0000000c2402/x/out.pdf', 'application/pdf', 'x.pdf'), 'archivo de otra empresa');
  perform pg_temp.must_fail(format('select public.whatsapp_queue_media(%L, null, %L, %L, %L, %L, null)', v_chat, 'video',
    '00000000-0000-0000-0000-0000000c2401/x/out.mp4', 'video/mp4', 'x.mp4'), 'tipo raro');
  perform set_config('test.chat', v_chat::text, true);
end $$;

-- La web no puede encolar archivos directo (solo la Edge Function).
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000c2406', true);
select pg_temp.must_fail(format('select public.whatsapp_queue_media(%L, auth.uid(), %L, %L, %L, %L, null)', current_setting('test.chat'), 'document',
  '00000000-0000-0000-0000-0000000c2401/x/out.pdf', 'application/pdf', 'x.pdf'), 'encolar desde la web');

select 'OK 240' as resultado;
rollback;
