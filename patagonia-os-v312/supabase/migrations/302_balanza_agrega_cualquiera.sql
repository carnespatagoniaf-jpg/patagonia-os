-- 302: 'balanza_agrega_cualquiera' (companies.features): en esa empresa cualquier usuario activo puede agregar una
-- balanza en Productos → Mis balanzas, no solo el dueño o un administrador.
-- Pedido del dueño, 19/12/2026: "configuráselo para todos los usuarios de Carnes Patagonia, solamente para Carnes
-- Patagonia". Se prende solo en Carnes Patagonia (11111111-…). Cambiar nombre y quitar una balanza siguen siendo de
-- dueño/admin. La sucursal tiene que seguir siendo de la empresa y estar activa.
--
-- register_branch_scale se redefine entera (regla de la auditoría 02/12), copiada de la 134 (ninguna migración
-- posterior la cambió): antes de aplicar, comparar con producción
--   select pg_get_functiondef('public.register_branch_scale(uuid,text,text,text,text,text,jsonb)'::regprocedure);
-- Rollback: 302_balanza_agrega_cualquiera.rollback.sql.

create or replace function public.register_branch_scale(
  p_branch_id uuid,
  p_scale_key text,
  p_name text,
  p_family text,
  p_brand text,
  p_model text,
  p_identity jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid;
  v_role text;
  v_key text := nullif(trim(coalesce(p_scale_key, '')), '');
  v_name text := left(nullif(trim(coalesce(p_name, '')), ''), 40);
  v_new boolean;
begin
  select company_id, role into v_company, v_role from public.profiles where id = v_user and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin')
     and not exists (select 1 from public.companies co
                     where co.id = v_company and 'balanza_agrega_cualquiera' = any(coalesce(co.features, '{}'))) then
    raise exception 'Solo el dueño o un administrador puede agregar una balanza';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company and active = true) then raise exception 'Sucursal inválida'; end if;
  if p_family is null or p_family not in ('systel', 'kretz') then raise exception 'Marca de balanza inválida'; end if;
  if p_identity is not null and jsonb_typeof(p_identity) <> 'object' then raise exception 'Identidad inválida'; end if;

  if v_key is null then
    v_key := p_family || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  elsif v_key !~ '^[a-z0-9-]{1,60}$' then
    raise exception 'Clave de balanza inválida';
  end if;

  v_new := not exists (select 1 from public.scale_profiles where company_id = v_company and branch_id = p_branch_id and scale_key = v_key);

  insert into public.scale_profiles (company_id, branch_id, scale_key, brand, model, name, family, identity, last_seen_at, updated_by, updated_at)
  values (v_company, p_branch_id, v_key, coalesce(nullif(trim(p_brand), ''), p_family), nullif(trim(coalesce(p_model, '')), ''),
          coalesce(v_name, initcap(p_family)), p_family, coalesce(p_identity, '{}'::jsonb), now(), v_user, now())
  on conflict (company_id, branch_id, scale_key) do update set
    family = excluded.family,
    model = coalesce(excluded.model, scale_profiles.model),
    -- La identidad solo se completa: nunca se borra con una lectura que no la trajo.
    identity = scale_profiles.identity || excluded.identity,
    -- El nombre lo elige el cliente: una reconexión no lo cambia.
    name = coalesce(scale_profiles.name, excluded.name),
    last_seen_at = now(),
    updated_by = v_user,
    updated_at = now();

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, p_branch_id, v_user, case when v_new then 'scale.register' else 'scale.reconnect' end, 'scale_profile', v_key,
          jsonb_build_object('family', p_family, 'brand', p_brand, 'model', p_model, 'identity', p_identity, 'name', v_name));
  return v_key;
end;
$$;

update public.companies
set features = coalesce(features, '{}') || array['balanza_agrega_cualquiera']
where id = '11111111-1111-1111-1111-111111111111' and not ('balanza_agrega_cualquiera' = any(coalesce(features, '{}')));

insert into public.schema_migrations (version) values ('302_balanza_agrega_cualquiera') on conflict do nothing;
