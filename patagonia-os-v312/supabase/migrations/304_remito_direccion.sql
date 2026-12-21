-- Dirección de la ficha del cliente y copia inmutable para el remito interno de cada venta a cuenta.
alter table public.customers add column if not exists address text;
alter table public.customer_charges add column if not exists delivery_address text;

create or replace function public.butcher_remito_caller(p_branch_id uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
begin
  select * into p from public.profiles where id = auth.uid() and active;
  if p.id is null then raise exception 'Perfil inválido'; end if;
  select features into f from public.companies where id = p.company_id and active;
  if not found or coalesce(f, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
      'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado'] then
    raise exception 'Esta operación requiere una carnicería activa';
  end if;
  if coalesce(p.denied_permissions, '{}') @> array['customers.manage']
      or coalesce(f, '{}') @> array['no:customers.manage']
      or not (p.role in ('owner', 'admin') or (p.role = 'cashier' and 'clientes_cajero' = any(f))) then
    raise exception 'No tenés permiso para esta acción';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = p.company_id and active)
      or not public.my_branch_allowed(p_branch_id) then raise exception 'Sucursal no autorizada'; end if;
  return p.company_id;
end;
$$;
revoke all on function public.butcher_remito_caller(uuid) from public, anon, authenticated;

-- Las firmas compartidas siguen disponibles para los demás sistemas.
create or replace function public.create_butcher_customer(p_branch_id uuid, p_name text, p_phone text default null,
  p_notes text default null, p_locality text default null, p_province text default null, p_address text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.butcher_remito_caller(p_branch_id);
  if length(p_address) > 1000 then raise exception 'La dirección admite hasta 1000 caracteres'; end if;
  r := public.create_customer(p_branch_id, p_name, p_phone, p_notes, p_locality, p_province);
  update public.customers set address = nullif(btrim(p_address), '') where id = (r->>'id')::uuid;
  return r;
end;
$$;
revoke all on function public.create_butcher_customer(uuid,text,text,text,text,text,text) from public, anon;
grant execute on function public.create_butcher_customer(uuid,text,text,text,text,text,text) to authenticated;

create or replace function public.update_butcher_customer(p_customer_id uuid, p_name text, p_phone text default null,
  p_notes text default null, p_payment_term_days int default null, p_active boolean default true,
  p_locality text default null, p_province text default null, p_address text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb; b uuid;
begin
  select branch_id into b from public.customers where id = p_customer_id and company_id = public.current_company_id() for update;
  perform public.butcher_remito_caller(b);
  if length(p_address) > 1000 then raise exception 'La dirección admite hasta 1000 caracteres'; end if;
  r := public.update_customer(p_customer_id, p_name, p_phone, p_notes, p_payment_term_days, p_active, p_locality, p_province);
  update public.customers set address = nullif(btrim(p_address), '') where id = p_customer_id;
  return r;
end;
$$;
revoke all on function public.update_butcher_customer(uuid,text,text,text,int,boolean,text,text,text) from public, anon;
grant execute on function public.update_butcher_customer(uuid,text,text,text,int,boolean,text,text,text) to authenticated;

create or replace function public.create_butcher_charge_with_items(p_customer_id uuid, p_branch_id uuid, p_charge_date date,
  p_items jsonb, p_reason text default null, p_adjustment numeric default 0, p_delivery_address text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb; c uuid; a text;
begin
  c := public.butcher_remito_caller(p_branch_id);
  select address into a from public.customers where id = p_customer_id and company_id = c for share;
  if not found then raise exception 'Cliente inválido'; end if;
  -- NULL = usar ficha; cadena vacía = remito sin dirección, aunque la ficha tenga una.
  a := nullif(btrim(coalesce(p_delivery_address, a)), '');
  if length(a) > 1000 then raise exception 'La dirección admite hasta 1000 caracteres'; end if;
  r := public.create_customer_charge_with_items(p_customer_id, p_branch_id, p_charge_date, p_items, p_reason, p_adjustment);
  update public.customer_charges set delivery_address = a where id = (r->>'id')::uuid and company_id = c;
  return r || jsonb_build_object('delivery_address', a);
end;
$$;
revoke all on function public.create_butcher_charge_with_items(uuid,uuid,date,jsonb,text,numeric,text) from public, anon;
grant execute on function public.create_butcher_charge_with_items(uuid,uuid,date,jsonb,text,numeric,text) to authenticated;

notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('304_remito_direccion') on conflict do nothing;
