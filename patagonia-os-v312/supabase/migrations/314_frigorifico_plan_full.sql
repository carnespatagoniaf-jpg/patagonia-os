-- Frigorífico incluido desde Full (también Empresa y Planta).
-- La marca 'frigorifico' sigue habilitando la pantalla a pedido en planes menores.
-- Las políticas RLS de frigo_* ya llaman a frigo_enabled(); no hace falta recrearlas.
create or replace function public.frigo_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.companies c
    where c.id = public.current_company_id()
      and ('frigorifico' = any(c.features) or public.plan_rank(c.plan) >= public.plan_rank('full'))
  );
$$;
revoke all on function public.frigo_enabled() from public, anon;
grant execute on function public.frigo_enabled() to authenticated;

-- Las RPC de escritura pasan por este helper. Mantener el control de rol existente.
create or replace function public.frigo_caller(out company_id uuid, out user_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  user_id := auth.uid();
  if user_id is null then raise exception 'Usuario no autenticado'; end if;
  select p.company_id, p.role into company_id, v_role
  from public.profiles p where p.id = user_id and p.active = true;
  if company_id is null then raise exception 'Perfil inválido'; end if;
  if not exists (
    select 1 from public.companies c
    where c.id = company_id
      and ('frigorifico' = any(c.features) or public.plan_rank(c.plan) >= public.plan_rank('full'))
  ) then
    raise exception 'Esta empresa no tiene la pantalla Frigorífico';
  end if;
  if v_role not in ('owner', 'admin', 'manager') then
    raise exception 'Tu usuario no puede cargar datos del frigorífico';
  end if;
end;
$$;
revoke all on function public.frigo_caller() from public, anon, authenticated;

insert into public.schema_migrations (version) values ('314_frigorifico_plan_full') on conflict do nothing;
