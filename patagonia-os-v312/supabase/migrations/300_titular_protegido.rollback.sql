-- Vuelve atrás la 300: saca la guarda del titular (update_staff_user vuelve a la versión de la 188), el trigger y la columna.
do $rb$
declare
  v_proc regprocedure := to_regprocedure('public.update_staff_user(uuid,text,text,uuid,boolean,text[])');
  v_def text;
  v_guard constant text := $g$  if p_profile_id <> v_caller_id and exists (
    select 1 from public.companies where id = v_caller_company_id and owner_profile_id = p_profile_id
  ) then
    raise exception 'Es el titular de la cuenta: solo él mismo puede cambiar sus datos';
  end if;

$g$;
begin
  v_def := replace(pg_get_functiondef(v_proc), E'\r\n', E'\n');
  if position(v_guard in v_def) > 0 then
    execute replace(v_def, v_guard, '');
  end if;
end
$rb$;
drop trigger if exists profiles_set_company_owner on public.profiles;
drop function if exists public.set_company_owner_on_first_admin();
alter table public.companies drop column if exists owner_profile_id;
delete from public.schema_migrations where version = '300_titular_protegido';
