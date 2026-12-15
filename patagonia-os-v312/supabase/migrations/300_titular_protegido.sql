-- 300: el titular de la cuenta no lo puede bloquear nadie (2026-12-15).
--
-- En Don Roque distribuidora de carnes otra administradora desactivó y le sacó todos los permisos a la dueña
-- (13/12). El rol 'owner' está reservado al equipo de Patagonia OS, así que el dueño de cada cliente es un
-- 'admin' más y cualquier otro admin lo podía desactivar, recortar o borrar.
--
-- Ahora cada empresa tiene su titular (companies.owner_profile_id). Sobre el titular, nadie más que él mismo
-- puede usar update_staff_user (y sobre sí mismo ya rige la 188: no se desactiva ni se cambia rol ni permisos).
-- delete-staff-user también lo rechaza. El cambio de titular lo hace el equipo de Patagonia OS a mano.
--
-- Titular de las empresas que ya existen: el usuario con el mail con que se dio de alta (client.create); si no
-- hay alta registrada, el primer admin/owner que se creó. En Don Roque distribuidora de carnes, Gisela (pedido
-- de Fran, 15/12: la empresa se dio de alta con el mail del negocio, pero la dueña es ella).
-- Las empresas nuevas toman como titular al primer admin/owner que se les crea (trigger).

-- Sin foreign key a propósito: profiles ya apunta a companies, y una segunda relación entre las dos tablas
-- vuelve ambiguo el profiles→companies(...) que usa AuthProvider (PostgREST contesta 300 y nadie entra).
alter table public.companies
  add column if not exists owner_profile_id uuid;

comment on column public.companies.owner_profile_id is
  'Titular de la cuenta: nadie más que él mismo lo puede editar, desactivar ni borrar (300).';

-- Empresas que ya existen
with alta as (
  select distinct on (company_id) company_id, lower(new_data->>'owner_email') as email
  from public.audit_log
  where action = 'client.create'
  order by company_id, id
),
por_alta as (
  select a.company_id, p.id
  from alta a
  join public.profiles p on p.company_id = a.company_id
  join auth.users u on u.id = p.id and lower(u.email) = a.email
),
primero as (
  select distinct on (p.company_id) p.company_id, p.id
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.role in ('owner', 'admin')
  order by p.company_id, (p.role = 'owner') desc, u.created_at
)
update public.companies c
set owner_profile_id = coalesce(
  case when c.id = 'f9c70273-9685-4900-a3c7-621375617556'
            and exists (select 1 from public.profiles where id = '978341bf-8faf-4b1f-bc8d-3c5a88cff540' and company_id = c.id)
       then '978341bf-8faf-4b1f-bc8d-3c5a88cff540'::uuid end,
  (select id from por_alta where company_id = c.id),
  (select id from primero where company_id = c.id))
where c.owner_profile_id is null;

-- Empresas nuevas: el primer admin/owner que se crea queda de titular
create or replace function public.set_company_owner_on_first_admin()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.role in ('owner', 'admin') then
    update public.companies
    set owner_profile_id = new.id
    where id = new.company_id and owner_profile_id is null;
  end if;
  return new;
end;
$function$;

drop trigger if exists profiles_set_company_owner on public.profiles;
create trigger profiles_set_company_owner
  after insert on public.profiles
  for each row execute function public.set_company_owner_on_first_admin();

-- update_staff_user: función entera, copiada de producción el 15/12/2026 (con las guardas de la 188), más la del titular.
CREATE OR REPLACE FUNCTION public.update_staff_user(p_profile_id uuid, p_full_name text, p_role text, p_branch_id uuid, p_active boolean, p_denied_permissions text[] DEFAULT '{}'::text[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_caller_id uuid := auth.uid();
  v_caller_company_id uuid;
  v_caller_role text;
  v_target_role text;
begin
  if v_caller_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id, role into v_caller_company_id, v_caller_role
  from public.profiles
  where id = v_caller_id and active = true;

  if v_caller_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  if v_caller_role not in ('owner', 'admin') then
    raise exception 'No autorizado';
  end if;

  if p_role not in ('admin', 'manager', 'cashier', 'production', 'readonly', 'accountant') then
    raise exception 'Rol inválido';
  end if;

  if p_full_name is null or length(trim(p_full_name)) = 0 then
    raise exception 'El nombre es obligatorio';
  end if;

  if not exists (
    select 1 from public.branches where id = p_branch_id and company_id = v_caller_company_id
  ) then
    raise exception 'Sucursal inválida';
  end if;

  select role into v_target_role
  from public.profiles
  where id = p_profile_id and company_id = v_caller_company_id;

  if v_target_role is null then
    raise exception 'Usuario inválido';
  end if;

  if v_target_role = 'owner' then
    raise exception 'No se puede editar a un usuario dueño';
  end if;

  if p_profile_id <> v_caller_id and exists (
    select 1 from public.companies where id = v_caller_company_id and owner_profile_id = p_profile_id
  ) then
    raise exception 'Es el titular de la cuenta: solo él mismo puede cambiar sus datos';
  end if;

  if p_profile_id = v_caller_id and p_active = false then
    raise exception 'No podés desactivar tu propio usuario';
  end if;

  if p_profile_id = v_caller_id and (
    p_role is distinct from v_target_role
    or coalesce(p_denied_permissions, '{}') is distinct from
       (select coalesce(pr.denied_permissions, '{}') from public.profiles pr where pr.id = p_profile_id)
  ) then
    raise exception 'No podés cambiar tu propio rol ni lo que ves: lo cambia otro administrador o el dueño';
  end if;

  update public.profiles
  set full_name = trim(p_full_name),
      role = p_role,
      branch_id = p_branch_id,
      active = p_active,
      denied_permissions = coalesce(p_denied_permissions, '{}')
  where id = p_profile_id;

  insert into public.audit_log (
    company_id, branch_id, user_id, action, entity_type, entity_id, new_data
  ) values (
    v_caller_company_id, p_branch_id, v_caller_id, 'user.update', 'profile', p_profile_id::text,
    jsonb_build_object('full_name', p_full_name, 'role', p_role, 'branch_id', p_branch_id, 'active', p_active, 'denied_permissions', p_denied_permissions)
  );
end;
$function$;

insert into public.schema_migrations (version) values ('300_titular_protegido') on conflict do nothing;
