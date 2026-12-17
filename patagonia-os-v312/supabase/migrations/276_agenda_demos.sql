-- Agenda de demos de Google -> embudo de interesados (pedido del dueño, 03/12/2026: "los links para que guarden
-- su reunión y me quede guardada con información, y se conecte con Meet").
--
-- La agenda es una página de reservas de Google Calendar ("Demo de Patagonia System", cuenta patagonia carnes),
-- con Meet automático y un formulario (negocio, zona, locales, balanza, sistema actual). Un Apps Script en esa
-- misma cuenta (tools/agenda-google/Code.gs) mira el calendario cada 5 minutos y por cada reserva nueva, cambiada
-- o cancelada llama a register_demo_booking() con la clave anónima + un token propio.
--
-- 1) demo_booking_settings (una fila): el token que el script tiene que mandar. Sin el token no entra nada.
-- 2) platform_leads.google_event_id / demo_at: la reserva de Google (única) y cuándo es la demo.
-- 3) register_demo_booking():
--    * reserva nueva: si el teléfono ya está en el embudo lo pasa a "demo" (salvo que ya sea cliente, "alta");
--      si no, lo carga en "demo" con origen "Agenda Google". Próximo contacto = el día de la demo.
--    * la misma reserva otra vez sin cambios: no hace nada (el script puede mandarla repetida).
--    * reprogramada: actualiza día y hora. Cancelada: lo deja anotado y para hoy, así se le escribe.
-- 4) demo_booking_events: lo que llegó y qué se hizo, para revisar si algo no entra.

create table if not exists public.demo_booking_settings (
  id integer primary key default 1 check (id = 1),
  token text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  last_call_at timestamptz
);

insert into public.demo_booking_settings (id) values (1) on conflict (id) do nothing;

alter table public.demo_booking_settings enable row level security;
-- Sin policies a propósito.

create table if not exists public.demo_booking_events (
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  payload jsonb not null,
  result text
);

alter table public.demo_booking_events enable row level security;
-- Sin policies a propósito.

drop trigger if exists zz_accountant_readonly on public.demo_booking_settings;
create trigger zz_accountant_readonly before insert or update or delete on public.demo_booking_settings
  for each statement execute function public.accountant_readonly_guard();

drop trigger if exists zz_accountant_readonly on public.demo_booking_events;
create trigger zz_accountant_readonly before insert or update or delete on public.demo_booking_events
  for each statement execute function public.accountant_readonly_guard();

alter table public.platform_leads add column if not exists google_event_id text;
alter table public.platform_leads add column if not exists demo_at timestamptz;
create unique index if not exists platform_leads_google_event_id_key on public.platform_leads (google_event_id);

-- "jue 10/12 11:00" en hora de Argentina.
create or replace function public.demo_booking_when(p_at timestamptz)
returns text
language sql
immutable
set search_path = public
as $$
  select (array['dom','lun','mar','mié','jue','vie','sáb'])[extract(dow from p_at at time zone 'America/Argentina/Buenos_Aires')::int + 1]
         || ' ' || to_char(p_at at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
$$;

revoke all on function public.demo_booking_when(timestamptz) from public, anon, authenticated;

-- p_booking: {event_id, status ("confirmed" | "cancelled"), start (ISO), name, email, phone, business, city,
-- branches, scale, current_system, meet_link}. Devuelve qué hizo.
create or replace function public.register_demo_booking(p_token text, p_booking jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event text := nullif(left(trim(coalesce(p_booking->>'event_id', '')), 200), '');
  v_cancelled boolean := coalesce(p_booking->>'status', '') = 'cancelled';
  v_start timestamptz;
  v_name text := nullif(left(trim(coalesce(p_booking->>'name', '')), 120), '');
  v_email text := nullif(left(trim(coalesce(p_booking->>'email', '')), 200), '');
  v_phone text := nullif(left(trim(coalesce(p_booking->>'phone', '')), 40), '');
  v_business text := nullif(left(trim(coalesce(p_booking->>'business', '')), 120), '');
  v_city text := nullif(left(trim(coalesce(p_booking->>'city', '')), 120), '');
  v_branches text := nullif(left(trim(coalesce(p_booking->>'branches', '')), 60), '');
  v_scale text := nullif(left(trim(coalesce(p_booking->>'scale', '')), 120), '');
  v_system text := nullif(left(trim(coalesce(p_booking->>'current_system', '')), 120), '');
  v_meet text := nullif(left(trim(coalesce(p_booking->>'meet_link', '')), 200), '');
  v_digits text := public.lead_phone_digits(p_booking->>'phone');
  v_lead public.platform_leads%rowtype;
  v_info text;
  v_result text;
begin
  if p_token is null or p_token is distinct from (select token from public.demo_booking_settings where id = 1) then
    raise exception 'No autorizado';
  end if;
  update public.demo_booking_settings set last_call_at = now() where id = 1;

  if v_event is null then
    v_result := 'sin reserva';
  else
    begin
      v_start := (p_booking->>'start')::timestamptz;
    exception when others then
      v_start := null;
    end;
    if v_digits is not null and length(v_digits) < 8 then
      v_digits := null;
    end if;

    select * into v_lead from public.platform_leads where google_event_id = v_event for update;

    if v_cancelled then
      if v_lead.id is null then
        v_result := 'cancelada sin cargar';
      elsif v_lead.demo_at is null then
        v_result := 'cancelada repetida';
      else
        update public.platform_leads
        set note = left('Canceló la demo del ' || public.demo_booking_when(v_lead.demo_at) || coalesce(E'\n' || note, ''), 4000),
            demo_at = null,
            next_contact_on = case when stage <> 'alta' then public.today_ar() else next_contact_on end,
            updated_at = now()
        where id = v_lead.id;
        v_result := 'cancelada';
      end if;
    elsif v_start is null then
      v_result := 'sin fecha';
    elsif v_lead.id is not null and v_lead.demo_at = v_start then
      v_result := 'sin cambios';
    elsif v_lead.id is not null then
      update public.platform_leads
      set note = left('Demo reprogramada: ' || public.demo_booking_when(v_start) || coalesce(E'\n' || note, ''), 4000),
          demo_at = v_start,
          next_contact_on = case when stage <> 'alta' then (v_start at time zone 'America/Argentina/Buenos_Aires')::date else next_contact_on end,
          updated_at = now()
      where id = v_lead.id;
      v_result := 'reprogramada';
    else
      v_info := 'Demo agendada: ' || public.demo_booking_when(v_start)
        || coalesce(' · Meet: ' || v_meet, '')
        || coalesce(E'\nMail: ' || v_email, '')
        || coalesce(E'\nLocales: ' || v_branches, '')
        || coalesce(E'\nBalanza: ' || v_scale, '')
        || coalesce(E'\nSistema actual: ' || v_system, '');

      if v_digits is not null then
        select * into v_lead from public.platform_leads
        where phone_digits = v_digits and google_event_id is null
        order by created_at
        limit 1
        for update;
      end if;

      if v_lead.id is null then
        insert into public.platform_leads (
          business_name, contact_name, phone, city, stage, source, note, next_contact_on, replied_at,
          google_event_id, demo_at
        )
        values (
          coalesce(v_business, v_name, 'Sin nombre'), v_name, v_phone, v_city, 'demo', 'Agenda Google', v_info,
          (v_start at time zone 'America/Argentina/Buenos_Aires')::date, now(), v_event, v_start
        )
        on conflict (google_event_id) do nothing;
        v_result := case when found then 'nuevo' else 'repetida' end;
      else
        update public.platform_leads
        set stage = case when stage in ('contacto', 'perdido') then 'demo' else stage end,
            lost_reason = case when stage = 'perdido' then null else lost_reason end,
            contact_name = coalesce(contact_name, v_name),
            phone = coalesce(phone, v_phone),
            city = coalesce(city, v_city),
            business_name = case when business_name in ('Sin nombre', coalesce(contact_name, '')) and v_business is not null
                                 then v_business else business_name end,
            note = left(v_info || coalesce(E'\n' || note, ''), 4000),
            next_contact_on = case when stage <> 'alta' then (v_start at time zone 'America/Argentina/Buenos_Aires')::date else next_contact_on end,
            replied_at = coalesce(replied_at, now()),
            google_event_id = v_event,
            demo_at = v_start,
            updated_at = now()
        where id = v_lead.id;
        v_result := 'existente';
      end if;
    end if;
  end if;

  insert into public.demo_booking_events (payload, result) values (coalesce(p_booking, '{}'::jsonb), v_result);
  return v_result;
end;
$$;

revoke all on function public.register_demo_booking(text, jsonb) from public;
grant execute on function public.register_demo_booking(text, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('276_agenda_demos') on conflict do nothing;
