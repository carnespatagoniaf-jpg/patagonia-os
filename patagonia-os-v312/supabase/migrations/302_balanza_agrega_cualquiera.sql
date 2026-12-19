-- 302: 'balanza_agrega_cualquiera' (companies.features): en esa empresa cualquier usuario activo puede agregar una
-- balanza en Productos → Mis balanzas, no solo el dueño o un administrador.
-- Pedido del dueño, 19/12/2026: "configuráselo para todos los usuarios de Carnes Patagonia, solamente para Carnes
-- Patagonia". Se prende desde el panel de plataforma ("Pantallas a pedido"), solo en Carnes Patagonia: esta migración
-- no cambia datos (así la publicación automática la aplica sola). Cambiar nombre y quitar una balanza siguen siendo de
-- dueño/admin. La sucursal tiene que seguir siendo de la empresa y estar activa.
--
-- register_branch_scale se redefine entera (regla de la auditoría 02/12), copiada de la 134 (ninguna migración
-- posterior la cambió): antes de aplicar, comparar con producción
--   select pg_get_functiondef('public.register_branch_scale(uuid,text,text,text,text,text,jsonb)'::regprocedure);
-- set_company_feature también entera, copiada de la 299 (la última que la cambió) + 'balanza_agrega_cualquiera'.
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

CREATE OR REPLACE FUNCTION public.set_company_feature(p_company_id uuid, p_feature text, p_enabled boolean)
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_features text[];
begin
  if not public.am_i_platform_admin() then
    raise exception 'No autorizado';
  end if;
  if p_feature is null or p_feature not in ('frigorifico', 'cuentas', 'gastos', 'reporte_ventas', 'ventas_detalle', 'paquetes',
                                             'venta_ruta', 'costo_parejo', 'traer_balanza', 'pedidos',
                                             'sin_carniceria', 'pedidos_tienda', 'productos_por_local', 'etiquetas_caja',
                                             'precios_excel', 'freezer', 'reparto', 'sistema_frigorifico', 'sistema_envasado',
                                             'sistema_fiambreria', 'sistema_supermercado', 'whatsapp', 'balanzas_v2',
                                             'delivery', 'caja_primer_conteo', 'qr_mercado_pago', 'clientes_cajero',
                                             'cierre_transferencia_sola', 'balanza_agrega_cualquiera') then
    raise exception 'Pantalla inválida';
  end if;
  update public.companies
  set features = case
    when coalesce(p_enabled, false) then (select array(select distinct unnest(features || array[p_feature])))
    else array_remove(features, p_feature)
  end
  where id = p_company_id
  returning features into v_features;
  if not found then
    raise exception 'Cliente inválido';
  end if;
  return v_features;
end;
$function$;

insert into public.schema_migrations (version) values ('302_balanza_agrega_cualquiera') on conflict do nothing;

notify pgrst, 'reload schema';
