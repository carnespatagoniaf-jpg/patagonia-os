-- 252: Sistema Supermercado, etapa 1 (pedido del dueño 30/11/2026). Sexto producto de Patagonia OS, pensado para una
-- cadena (varias sucursales, muchas cajas, decenas de miles de productos), con un súper real como primer cliente.
-- Una empresa es Supermercado si companies.features tiene 'sistema_supermercado' (panel de plataforma, "Sistema").
--
-- Esta etapa: cada producto puede tener VARIOS códigos de barras (EAN-13, EAN-8, UPC, DUN-14 de la caja del
-- proveedor). El código interno (products.code) sigue igual; estos son alias que Mostrador lee al escanear.
--   * product_barcodes: (empresa, código) único: un mismo EAN no puede ser de dos productos.
--   * set_product_barcode / remove_product_barcode: dueño, administrador o encargado. Un código que es el código
--     interno de OTRO producto se rechaza (Mostrador no sabría cuál cobrar).
--   * La tabla se lee directo (RLS por empresa) para que la caja la tenga entera, también sin internet.
-- Vale para cualquier empresa (no solo Supermercado): la pantalla "Códigos de barras" la muestra el menú del súper.

-- 1) La clave nueva en la lista de set_company_feature (como 246, 247, 249, 250).
do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_supermercado''' in v_def) > 0 then return; end if;
  if position('''sistema_fiambreria''' in v_def) = 0 then
    raise exception 'set_company_feature no tiene la lista esperada (falta la 250)';
  end if;
  execute regexp_replace(v_def, '''sistema_fiambreria''', '''sistema_fiambreria'', ''sistema_supermercado''');
end
$mig$;

-- 2) Códigos de barras de cada producto.
create table if not exists public.product_barcodes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  product_id uuid not null references public.products(id) on delete cascade,
  barcode text not null check (barcode ~ '^[0-9]{6,14}$'),
  -- Unidades que trae ese código: 1 = la unidad; 12 = la caja del proveedor (DUN-14) que se vende o se recibe entera.
  units numeric(10,3) not null default 1 check (units > 0),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (company_id, barcode)
);
create index if not exists product_barcodes_product on public.product_barcodes (company_id, product_id);

alter table public.product_barcodes enable row level security;
revoke all on public.product_barcodes from anon, authenticated;
grant select on public.product_barcodes to authenticated;
drop policy if exists product_barcodes_company_read on public.product_barcodes;
create policy product_barcodes_company_read on public.product_barcodes
  for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.product_barcodes;
create trigger zz_accountant_readonly before insert or update or delete on public.product_barcodes
  for each statement execute function public.accountant_readonly_guard();

create or replace function public.product_barcode_caller(out company_id uuid, out user_id uuid)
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
  select p.company_id, p.role into company_id, v_role from public.profiles p where p.id = user_id and p.active = true;
  if company_id is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then
    raise exception 'Solo el dueño, un administrador o el encargado cargan códigos de barras';
  end if;
end;
$$;
revoke all on function public.product_barcode_caller() from public, anon, authenticated;

-- Asigna un código a un producto. Si el código ya era de OTRO producto, lo pasa (p_move = true) o avisa.
create or replace function public.set_product_barcode(p_product_id uuid, p_barcode text, p_units numeric default 1, p_move boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_code text := regexp_replace(coalesce(p_barcode, ''), '\s', '', 'g');
  v_units numeric := round(coalesce(p_units, 1), 3);
  v_product public.products%rowtype;
  v_existing public.product_barcodes%rowtype;
  v_other text;
  v_id uuid;
begin
  select * into c from public.product_barcode_caller();
  select * into v_product from public.products where id = p_product_id and company_id = c.company_id;
  if v_product.id is null then raise exception 'Producto inválido'; end if;
  if v_code !~ '^[0-9]{6,14}$' then raise exception 'El código de barras son de 6 a 14 números'; end if;
  if v_units <= 0 or v_units > 10000 then raise exception 'Las unidades del código no son válidas'; end if;

  select name into v_other from public.products
  where company_id = c.company_id and code = v_code and id <> p_product_id and active;
  if v_other is not null then
    raise exception 'El código % es el código interno de "%": cambiá ese código antes', v_code, v_other;
  end if;

  select * into v_existing from public.product_barcodes where company_id = c.company_id and barcode = v_code for update;
  if v_existing.id is not null and v_existing.product_id <> p_product_id then
    if not coalesce(p_move, false) then
      select name into v_other from public.products where id = v_existing.product_id;
      raise exception 'El código % ya es de "%"', v_code, v_other using hint = 'barcode_taken';
    end if;
    update public.product_barcodes set product_id = p_product_id, units = v_units, created_by = c.user_id, created_at = now()
    where id = v_existing.id returning id into v_id;
  elsif v_existing.id is not null then
    update public.product_barcodes set units = v_units where id = v_existing.id returning id into v_id;
  else
    insert into public.product_barcodes (company_id, product_id, barcode, units, created_by)
    values (c.company_id, p_product_id, v_code, v_units, c.user_id)
    returning id into v_id;
  end if;

  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, c.user_id, 'product.barcode.set', 'product', p_product_id::text,
          case when v_existing.id is null then null else jsonb_build_object('product_id', v_existing.product_id, 'units', v_existing.units) end,
          jsonb_build_object('barcode', v_code, 'units', v_units, 'product', v_product.name));
  return v_id;
end;
$$;

create or replace function public.remove_product_barcode(p_barcode text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_row public.product_barcodes%rowtype;
begin
  select * into c from public.product_barcode_caller();
  delete from public.product_barcodes where company_id = c.company_id and barcode = trim(p_barcode) returning * into v_row;
  if v_row.id is null then raise exception 'Ese código no está cargado'; end if;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, old_data)
  values (c.company_id, c.user_id, 'product.barcode.remove', 'product', v_row.product_id::text,
          jsonb_build_object('barcode', v_row.barcode, 'units', v_row.units));
end;
$$;

-- Importar → Productos con la columna "Código de barras": [{code, barcode}] por el código interno del producto.
-- Nunca pisa un código que ya es de otro producto: lo cuenta en "taken" para avisar. Devuelve los contadores.
create or replace function public.import_product_barcodes(p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_row jsonb;
  v_code text;
  v_barcode text;
  v_product uuid;
  v_owner uuid;
  v_added integer := 0;
  v_same integer := 0;
  v_taken integer := 0;
  v_invalid integer := 0;
begin
  select * into c from public.product_barcode_caller();
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Formato inválido'; end if;
  if jsonb_array_length(p_rows) > 20000 then raise exception 'Hasta 20.000 códigos por vez'; end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_code := trim(coalesce(v_row->>'code', ''));
    v_barcode := regexp_replace(coalesce(v_row->>'barcode', ''), '\s', '', 'g');
    select id into v_product from public.products where company_id = c.company_id and code = v_code order by active desc limit 1;
    if v_product is null or v_barcode !~ '^[0-9]{6,14}$'
       or exists (select 1 from public.products where company_id = c.company_id and code = v_barcode and id <> v_product and active) then
      v_invalid := v_invalid + 1;
      continue;
    end if;
    select product_id into v_owner from public.product_barcodes where company_id = c.company_id and barcode = v_barcode;
    if v_owner is null then
      insert into public.product_barcodes (company_id, product_id, barcode, created_by) values (c.company_id, v_product, v_barcode, c.user_id);
      v_added := v_added + 1;
    elsif v_owner = v_product then
      v_same := v_same + 1;
    else
      v_taken := v_taken + 1;
    end if;
  end loop;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, c.user_id, 'product.barcode.import', 'product', null,
          jsonb_build_object('added', v_added, 'same', v_same, 'taken', v_taken, 'invalid', v_invalid));
  return jsonb_build_object('added', v_added, 'same', v_same, 'taken', v_taken, 'invalid', v_invalid);
end;
$$;
revoke all on function public.import_product_barcodes(jsonb) from public, anon;
grant execute on function public.import_product_barcodes(jsonb) to authenticated;

revoke all on function public.set_product_barcode(uuid, text, numeric, boolean) from public, anon;
grant execute on function public.set_product_barcode(uuid, text, numeric, boolean) to authenticated;
revoke all on function public.remove_product_barcode(text) from public, anon;
grant execute on function public.remove_product_barcode(text) to authenticated;

insert into public.schema_migrations (version) values ('252_sistema_supermercado') on conflict do nothing;
