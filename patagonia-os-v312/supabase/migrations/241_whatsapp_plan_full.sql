-- 241: WhatsApp en la caja viene con el plan Full (decisión del dueño, 30/11/2026: "se lo pondría a todos en el plan
-- full"). Hasta ahora (217) solo lo veía una empresa con la pantalla a pedido 'whatsapp'.
--
-- Ahora la pantalla está prendida para toda empresa con plan Full o más (Full, Empresa, Planta). La clave 'whatsapp' de
-- "Pantallas a pedido" queda para dársela a una empresa de un plan menor. Para sacársela a una empresa Full:
-- companies.features 'no:page:whatsapp' (solo esconde la pantalla en la web) o bajar el plan.
-- Si una empresa baja de plan, deja de ver la pantalla y la base deja de dejarle leer o mandar; lo que el puente ya
-- tenía conectado sigue recibiendo (se ve si vuelve a subir de plan). "Desconectar" antes de bajar el plan.

-- ¿La empresa tiene WhatsApp? Pantalla a pedido o plan Full o más.
create or replace function public.whatsapp_company_enabled(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select 'whatsapp' = any(c.features) or public.plan_rank(c.plan) >= public.plan_rank('full')
    from public.companies c where c.id = p_company_id
  ), false);
$$;
revoke all on function public.whatsapp_company_enabled(uuid) from public, anon, authenticated;

create or replace function public.whatsapp_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.whatsapp_company_enabled(public.current_company_id());
$$;
revoke all on function public.whatsapp_enabled() from public, anon;
grant execute on function public.whatsapp_enabled() to authenticated;

create or replace function public.whatsapp_profile()
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  select * into v_profile from public.profiles where id = auth.uid() and active = true;
  if v_profile.id is null then raise exception 'Perfil inválido'; end if;
  if v_profile.role not in ('owner', 'admin', 'manager', 'cashier') then
    raise exception 'No tenés permiso para WhatsApp';
  end if;
  if not public.whatsapp_company_enabled(v_profile.company_id) then
    raise exception 'WhatsApp viene con el plan Full';
  end if;
  return v_profile;
end;
$$;
revoke all on function public.whatsapp_profile() from public, anon, authenticated;

insert into public.schema_migrations (version) values ('241_whatsapp_plan_full') on conflict do nothing;
