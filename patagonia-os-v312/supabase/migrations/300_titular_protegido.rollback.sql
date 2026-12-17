-- Vuelve atrás la 300: update_staff_user queda como en producción antes de la 300 (con las guardas de la 188),
-- y se sacan el trigger y la columna del titular.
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

drop trigger if exists profiles_set_company_owner on public.profiles;
drop function if exists public.set_company_owner_on_first_admin();
alter table public.companies drop column if exists owner_profile_id;
delete from public.schema_migrations where version = '300_titular_protegido';
