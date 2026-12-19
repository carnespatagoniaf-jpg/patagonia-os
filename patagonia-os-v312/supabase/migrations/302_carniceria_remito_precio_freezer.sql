-- Primera tanda de carnicerías. No activa empresas ni cambia datos históricos.
alter table public.customers add column if not exists address text;
alter table public.customer_charges add column if not exists delivery_address text;

-- Clasificación equivalente a companySystem + sin_carniceria. Nunca por nombre.
create or replace function public.butcher_company(p_company_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.companies c where c.id = p_company_id and c.active
    and not (coalesce(c.features, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
      'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado']));
$$;
revoke all on function public.butcher_company(uuid) from public, anon, authenticated;

-- Permisos existentes, incluidos los recortes de empresa/usuario y los locales a cargo (191).
create or replace function public.butcher_caller(p_permission text, p_branch_id uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
begin
  select * into p from public.profiles where id = auth.uid() and active;
  if p.id is null or not public.butcher_company(p.company_id) then
    raise exception 'Esta operación requiere una carnicería activa';
  end if;
  select features into f from public.companies where id = p.company_id;
  if coalesce(p.denied_permissions, '{}') @> array[p_permission]
     or coalesce(f, '{}') @> array['no:' || p_permission] then
    raise exception 'No tenés permiso para esta acción';
  end if;
  if not (case p_permission
    when 'inventory.adjust' then p.role in ('owner', 'admin', 'manager')
    when 'customers.manage' then p.role in ('owner', 'admin') or (p.role = 'cashier' and 'clientes_cajero' = any(f))
    when 'freezer.manage' then p.role in ('owner', 'admin', 'manager', 'production', 'cashier')
    else false end) then raise exception 'No tenés permiso para esta acción'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = p.company_id and active)
     or not public.my_branch_allowed(p_branch_id) then raise exception 'Sucursal no autorizada'; end if;
  return p.company_id;
end;
$$;
revoke all on function public.butcher_caller(text, uuid) from public, anon, authenticated;

-- Usa la actualización existente sin reenviar el costo ni el resto de la ficha.
create or replace function public.update_butcher_retail_price(p_branch_id uuid, p_product_id uuid, p_price numeric)
returns void language plpgsql security definer set search_path = public as $$
declare c uuid;
begin
  c := public.butcher_caller('inventory.adjust', p_branch_id);
  if p_price is null or p_price < 0 or p_price > 1000000000 or p_price::text in ('NaN', 'Infinity', '-Infinity') then
    raise exception 'Precio inválido';
  end if;
  if not exists (select 1 from public.products where id = p_product_id and company_id = c
    and (branch_id is null or branch_id = p_branch_id) for update) then raise exception 'Producto inválido'; end if;
  perform public.bulk_update_product_prices(jsonb_build_array(jsonb_build_object('product_id', p_product_id, 'price_retail', round(p_price, 2))));
end;
$$;
revoke all on function public.update_butcher_retail_price(uuid, uuid, numeric) from public, anon;
grant execute on function public.update_butcher_retail_price(uuid, uuid, numeric) to authenticated;

-- Las firmas compartidas no cambian. Estas variantes agregan dirección en la misma transacción.
create or replace function public.create_butcher_customer(p_branch_id uuid, p_name text, p_phone text default null,
  p_notes text default null, p_locality text default null, p_province text default null, p_address text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.butcher_caller('customers.manage', p_branch_id);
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
  perform public.butcher_caller('customers.manage', b);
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
  c := public.butcher_caller('customers.manage', p_branch_id);
  select address into a from public.customers where id = p_customer_id and company_id = c for share;
  if not found then raise exception 'Cliente inválido'; end if;
  -- NULL = tomar ficha; cadena vacía = remito sin dirección, aun si la ficha tiene una.
  a := nullif(btrim(coalesce(p_delivery_address, a)), '');
  if length(a) > 1000 then raise exception 'La dirección admite hasta 1000 caracteres'; end if;
  r := public.create_customer_charge_with_items(p_customer_id, p_branch_id, p_charge_date, p_items, p_reason, p_adjustment);
  update public.customer_charges set delivery_address = a where id = (r->>'id')::uuid and company_id = c;
  return r || jsonb_build_object('delivery_address', a);
end;
$$;
revoke all on function public.create_butcher_charge_with_items(uuid,uuid,date,jsonb,text,numeric,text) from public, anon;
grant execute on function public.create_butcher_charge_with_items(uuid,uuid,date,jsonb,text,numeric,text) to authenticated;

-- Freezer ya tiene pantalla, administración y movimientos. Se refuerza el acceso a lo existente.
create or replace function public.freezer_enabled()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p join public.companies c on c.id = p.company_id
    where p.id = auth.uid() and p.active and public.butcher_company(c.id)
      and 'freezer' = any(c.features) and not ('no:freezer.manage' = any(c.features))
      and not ('no:page:freezer' = any(c.features))
      and not ('freezer.manage' = any(coalesce(p.denied_permissions, '{}')))
      and p.role in ('owner', 'admin', 'manager', 'production', 'cashier'));
$$;
revoke all on function public.freezer_enabled() from public, anon;
grant execute on function public.freezer_enabled() to authenticated;

create or replace function public.freezer_caller(p_branch_id uuid, out company_id uuid, out user_id uuid)
language plpgsql security definer set search_path = public as $$
begin
  company_id := public.butcher_caller('freezer.manage', p_branch_id);
  if not public.freezer_enabled() then raise exception 'La pantalla Freezer no está prendida para tu empresa'; end if;
  user_id := auth.uid();
end;
$$;
revoke all on function public.freezer_caller(uuid) from public, anon, authenticated;

drop policy if exists freezer_packages_branch_read on public.freezer_packages;
create policy freezer_packages_branch_read on public.freezer_packages as restrictive for select to authenticated
  using (public.my_branch_allowed(branch_id));

-- Un producto propio de un local no puede guardarse en otro, tampoco llamando la RPC directamente.
create or replace function public.freezer_package_scope_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.branches b join public.products p on p.id = new.product_id
    where b.id = new.branch_id and b.company_id = new.company_id and p.company_id = new.company_id
      and (p.branch_id is null or p.branch_id = new.branch_id)) then
    raise exception 'Producto o sucursal inválidos para este freezer';
  end if;
  return new;
end;
$$;
revoke all on function public.freezer_package_scope_guard() from public, anon, authenticated;
drop trigger if exists freezer_package_scope_guard on public.freezer_packages;
create trigger freezer_package_scope_guard before insert or update of company_id, branch_id, product_id
  on public.freezer_packages for each row execute function public.freezer_package_scope_guard();

notify pgrst, 'reload schema';
insert into public.schema_migrations (version) values ('302_carniceria_remito_precio_freezer') on conflict do nothing;
