-- Auditoría del 02/12/2026, tanda 3 (C-04): WhatsApp en tiempo real.
--
-- La pantalla de WhatsApp preguntaba cada 2 segundos si había chats o mensajes nuevos, y el número
-- del menú cada 5. Ahora la base avisa (Supabase Realtime) cuando cambia un chat o un mensaje y
-- la pantalla vuelve a leer solo entonces; la consulta periódica queda de respaldo, mucho más lenta.
--
-- Realtime respeta las mismas reglas de acceso: cada usuario solo recibe avisos de su empresa y
-- solo si tiene WhatsApp habilitado. No cambia datos.

do $$
declare
  v_table text;
begin
  -- En el Postgres vacío del CI no existe la publicación de Supabase.
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;
  foreach v_table in array array['whatsapp_chats', 'whatsapp_messages'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end $$;

insert into public.schema_migrations (version) values ('273_whatsapp_tiempo_real') on conflict do nothing;
