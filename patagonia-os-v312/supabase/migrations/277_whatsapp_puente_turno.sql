-- Auditoría del 02/12/2026, tanda 7 (C-05): un solo puente de WhatsApp a la vez, coordinado desde la base.
--
-- WhatsApp corta una sesión cuando otro programa abre el mismo número. Si quedaban dos puentes prendidos (la PC y el
-- servidor), se pisaban cada minuto: cortes, reconexiones y más riesgo de bloqueo. Ahora el puente pide "el turno"
-- (whatsapp_bridge_claim) en cada vuelta: solo el que lo tiene abre las sesiones. Los demás quedan de reserva y lo
-- toman solos si el principal deja de renovarlo (se apagó o se colgó). Así se puede dejar un segundo puente de
-- respaldo sin que se peleen.

create table if not exists public.whatsapp_bridge_lease (
  id integer primary key default 1 check (id = 1),
  holder text not null,
  claimed_at timestamptz not null default now(),
  renewed_at timestamptz not null default now(),
  until timestamptz not null
);
alter table public.whatsapp_bridge_lease enable row level security;
revoke all on public.whatsapp_bridge_lease from anon, authenticated;
drop trigger if exists zz_accountant_readonly on public.whatsapp_bridge_lease;
create trigger zz_accountant_readonly before insert or update or delete on public.whatsapp_bridge_lease
  for each statement execute function public.accountant_readonly_guard();

-- true = este puente tiene el turno (lo tomó o lo renovó) por p_seconds más.
create or replace function public.whatsapp_bridge_claim(p_holder text, p_seconds integer default 45)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_holder text := left(btrim(coalesce(p_holder, '')), 120);
  v_seconds integer := least(greatest(coalesce(p_seconds, 45), 10), 600);
  v_got text;
begin
  if v_holder = '' then return false; end if;
  insert into public.whatsapp_bridge_lease as l (id, holder, until)
  values (1, v_holder, now() + make_interval(secs => v_seconds))
  on conflict (id) do update
    set holder = excluded.holder,
        claimed_at = case when l.holder = excluded.holder then l.claimed_at else now() end,
        renewed_at = now(),
        until = excluded.until
    where l.holder = excluded.holder or l.until < now()
  returning holder into v_got;
  return v_got is not null;
end;
$$;

-- Al apagarse prolijo, el puente suelta el turno para que el de reserva lo tome enseguida.
create or replace function public.whatsapp_bridge_release(p_holder text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.whatsapp_bridge_lease where id = 1 and holder = left(btrim(coalesce(p_holder, '')), 120);
$$;

revoke all on function public.whatsapp_bridge_claim(text, integer) from public, anon, authenticated;
revoke all on function public.whatsapp_bridge_release(text) from public, anon, authenticated;
grant execute on function public.whatsapp_bridge_claim(text, integer) to service_role;
grant execute on function public.whatsapp_bridge_release(text) to service_role;

insert into public.schema_migrations (version) values ('277_whatsapp_puente_turno') on conflict do nothing;
