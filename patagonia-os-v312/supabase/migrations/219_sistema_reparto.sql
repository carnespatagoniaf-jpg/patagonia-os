-- 219: Sistema de Reparto (decisión del dueño 29/11/2026: "los sistemas tienen que ser sencillos, no podemos tener
-- 20 módulos"). Dos productos: Comercial (las carnicerías, como hasta hoy) y Reparto (achureros, polleros, medias
-- reses, cerdo). Una empresa es de Reparto si companies.features tiene 'reparto' (se elige en el panel de plataforma).
--
--   * La web le arma un menú propio y corto (nav.ts, repartoNavGroups) en vez del de la carnicería.
--   * 'reparto' trae incluida la venta en ruta: route_caller (161) y delivery_routes_enabled (218) aceptan
--     'venta_ruta' o 'reparto', así no hay que prender las dos.
--   * Las empresas que ya existen no cambian (ninguna tiene 'reparto').

create or replace function public.route_enabled_for(p_company uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.companies where id = p_company and features && array['venta_ruta', 'reparto']);
$$;
revoke all on function public.route_enabled_for(uuid) from public, anon, authenticated;

-- Misma función de 161 con el chequeo de la empresa en route_enabled_for.
create or replace function public.route_caller(p_admin boolean)
returns public.profiles
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v public.profiles%rowtype;
begin
  select * into v from public.profiles where id = auth.uid() and active;
  if v.id is null then raise exception 'Perfil inválido'; end if;
  if not public.route_enabled_for(v.company_id) then
    raise exception 'Esta empresa no tiene la venta en ruta habilitada';
  end if;
  if p_admin and v.role not in ('owner', 'admin') then
    raise exception 'Solo el dueño o un administrador';
  end if;
  return v;
end;
$$;
revoke all on function public.route_caller(boolean) from public, anon, authenticated;

create or replace function public.delivery_routes_enabled()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select public.route_enabled_for(public.current_company_id());
$$;
revoke all on function public.delivery_routes_enabled() from public, anon;
grant execute on function public.delivery_routes_enabled() to authenticated;

-- La clave nueva en la lista de set_company_feature, inyectada en la definición viva (como 211 y 214), justo después
-- de 'freezer' (214): después puede haber otras según la base (staging tiene 'balanzas_v2').
do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''reparto''' in v_def) > 0 then return; end if;
  if v_def !~ '''pedidos_tienda''[^)]*''freezer''' then
    raise exception 'set_company_feature no tiene la lista esperada';
  end if;
  execute regexp_replace(v_def, '''freezer''', '''freezer'', ''reparto''');
end
$mig$;

insert into public.schema_migrations (version) values ('219_sistema_reparto') on conflict do nothing;
