-- Reuniones: las demos agendadas por la página de Google se ven limpias en su propia pestaña del panel (pedido del
-- dueño, 03/12/2026: "reuniones y que se vea ahí limpio"). Corrige la 276:
--
-- 1) Etapa. En el embudo "demo" quiere decir "ya vio la demo". Una reserva NO es eso: el interesado queda (o vuelve)
--    en "contacto" hasta que el dueño aprieta "Ya vio la demo". Los que ya estaban en demo o alta no cambian.
-- 2) Los datos de la reunión van en columnas propias (Meet, mail, locales, balanza, sistema, cancelada) y NO en la
--    nota del interesado, que queda para lo que escribe el dueño.
-- 3) list_demo_meetings(): las reuniones para la pestaña "Reuniones" (solo platform admins).
-- 4) Arregla lo que la 276 ya cargó en producción (una reserva de prueba): etapa y nota como estaban.

alter table public.platform_leads add column if not exists demo_meet_link text;
alter table public.platform_leads add column if not exists demo_email text;
alter table public.platform_leads add column if not exists demo_branches text;
alter table public.platform_leads add column if not exists demo_scale text;
alter table public.platform_leads add column if not exists demo_system text;
alter table public.platform_leads add column if not exists demo_cancelled_at timestamptz;

create index if not exists platform_leads_demo_at_idx on public.platform_leads (demo_at) where demo_at is not null;

-- 4) Lo cargado por la 276: los datos pasan a las columnas, la nota y la etapa vuelven a como estaban.
update public.platform_leads l
set demo_meet_link = nullif(e.payload->>'meet_link', ''),
    demo_email = nullif(e.payload->>'email', ''),
    demo_branches = nullif(e.payload->>'branches', ''),
    demo_scale = nullif(e.payload->>'scale', ''),
    demo_system = nullif(e.payload->>'current_system', ''),
    note = nullif(trim(regexp_replace(coalesce(l.note, ''),
             '(Demo agendada: [^\n]*(\nMail: [^\n]*)?(\nLocales: [^\n]*)?(\nBalanza: [^\n]*)?(\nSistema actual: [^\n]*)?|Demo reprogramada: [^\n]*|Canceló la demo del [^\n]*)\n?', '', 'g')), ''),
    stage = case when l.stage = 'demo' then 'contacto' else l.stage end
from (
  select distinct on (payload->>'event_id') payload
  from public.demo_booking_events
  where payload->>'status' is distinct from 'cancelled'
  order by payload->>'event_id', id desc
) e
where l.google_event_id = e.payload->>'event_id';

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
  v_day date;
  v_lead public.platform_leads%rowtype;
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
    v_day := (v_start at time zone 'America/Argentina/Buenos_Aires')::date;
    if v_digits is not null and length(v_digits) < 8 then
      v_digits := null;
    end if;

    select * into v_lead from public.platform_leads where google_event_id = v_event for update;

    if v_cancelled then
      if v_lead.id is null then
        v_result := 'cancelada sin cargar';
      elsif v_lead.demo_cancelled_at is not null then
        v_result := 'cancelada repetida';
      else
        update public.platform_leads
        set demo_cancelled_at = now(),
            next_contact_on = case when stage <> 'alta' then public.today_ar() else next_contact_on end,
            updated_at = now()
        where id = v_lead.id;
        v_result := 'cancelada';
      end if;
    elsif v_start is null then
      v_result := 'sin fecha';
    elsif v_lead.id is not null and v_lead.demo_at = v_start and v_lead.demo_cancelled_at is null then
      v_result := 'sin cambios';
    elsif v_lead.id is not null then
      update public.platform_leads
      set demo_at = v_start,
          demo_cancelled_at = null,
          demo_meet_link = coalesce(v_meet, demo_meet_link),
          next_contact_on = case when stage <> 'alta' then v_day else next_contact_on end,
          updated_at = now()
      where id = v_lead.id;
      v_result := 'reprogramada';
    else
      if v_digits is not null then
        select * into v_lead from public.platform_leads
        where phone_digits = v_digits and google_event_id is null
        order by created_at
        limit 1
        for update;
      end if;

      if v_lead.id is null then
        insert into public.platform_leads (
          business_name, contact_name, phone, city, stage, source, next_contact_on, replied_at,
          google_event_id, demo_at, demo_meet_link, demo_email, demo_branches, demo_scale, demo_system
        )
        values (
          coalesce(v_business, v_name, 'Sin nombre'), v_name, v_phone, v_city, 'contacto', 'Agenda Google', v_day, now(),
          v_event, v_start, v_meet, v_email, v_branches, v_scale, v_system
        )
        on conflict (google_event_id) do nothing;
        v_result := case when found then 'nuevo' else 'repetida' end;
      else
        update public.platform_leads
        set stage = case when stage = 'perdido' then 'contacto' else stage end,
            lost_reason = case when stage = 'perdido' then null else lost_reason end,
            contact_name = coalesce(contact_name, v_name),
            phone = coalesce(phone, v_phone),
            city = coalesce(city, v_city),
            business_name = case when business_name in ('Sin nombre', coalesce(contact_name, '')) and v_business is not null
                                 then v_business else business_name end,
            next_contact_on = case when stage <> 'alta' then v_day else next_contact_on end,
            replied_at = coalesce(replied_at, now()),
            google_event_id = v_event,
            demo_at = v_start,
            demo_cancelled_at = null,
            demo_meet_link = v_meet,
            demo_email = v_email,
            demo_branches = v_branches,
            demo_scale = v_scale,
            demo_system = v_system,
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

-- 3) Reuniones para el panel: todas las que tienen fecha (las viejas también, la web separa próximas y pasadas).
create or replace function public.list_demo_meetings()
returns table (
  lead_id uuid,
  business_name text,
  contact_name text,
  phone text,
  city text,
  stage text,
  company_id uuid,
  demo_at timestamptz,
  meet_link text,
  email text,
  branches text,
  scale text,
  current_system text,
  cancelled_at timestamptz,
  note text
)
language sql
stable
security definer
set search_path = public
as $$
  select l.id, l.business_name, l.contact_name, l.phone, l.city, l.stage, l.company_id, l.demo_at,
         l.demo_meet_link, l.demo_email, l.demo_branches, l.demo_scale, l.demo_system, l.demo_cancelled_at, l.note
  from public.platform_leads l
  where public.am_i_platform_admin() and l.demo_at is not null
  order by l.demo_at
$$;

revoke all on function public.list_demo_meetings() from public, anon;
grant execute on function public.list_demo_meetings() to authenticated;

-- "Ya vio la demo" desde la pestaña Reuniones: contacto (o perdido) -> demo. Demo y alta quedan como están.
create or replace function public.mark_demo_seen(p_lead_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.am_i_platform_admin() then
    raise exception 'No autorizado';
  end if;
  update public.platform_leads
  set stage = case when stage in ('contacto', 'perdido') then 'demo' else stage end,
      lost_reason = case when stage = 'perdido' then null else lost_reason end,
      updated_at = now()
  where id = p_lead_id;
  if not found then
    raise exception 'Interesado inválido';
  end if;
end;
$$;

revoke all on function public.mark_demo_seen(uuid) from public, anon;
grant execute on function public.mark_demo_seen(uuid) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('283_reuniones') on conflict do nothing;
