-- 242: Productos propios de cada local (pantalla a pedido 'productos_por_local').
--
-- Pedido de LE carnicerias (30/11/2026): dos locales (LE Talar y LE Gama) con listas y códigos distintos.
-- Hasta acá el producto era de toda la empresa y el código único por empresa, así que importar la lista
-- de un local pisaba los productos del otro con el mismo código.
--
-- Modelo:
--   * products.branch_id: null = de todos los locales (como siempre, así quedan todos los productos que ya
--     existen); un local = el producto es solo de ese local.
--   * El código es único entre los productos de todos los locales, y dentro de cada local. Un producto de un
--     local no puede usar el código de uno de todos los locales (y al revés), así un código nunca es ambiguo.
--   * products_with_stock (Stock, Mostrador, Compras, balanzas...) muestra en cada local solo los de todos los
--     locales y los propios. products_price_list suma la columna branch_id para filtrar en la web.
--   * Con 'productos_por_local' prendida, lo que se crea en Stock o se importa queda para el local activo
--     (create_product / import_products avisan el local con set_config y un trigger lo pone). Sin la pantalla,
--     nada cambia para nadie.
--   * La importación busca el código solo entre los productos que ve ese local.
--   * No se puede mover stock de un producto de un local en otro local (trigger en inventory_movements):
--     protege pases, compras y ventas.
--   * set_products_vat_rate suma p_branch_id (opcional): con códigos, cambia solo los que ve ese local.

-- 1) Columna
alter table public.products add column if not exists branch_id uuid references public.branches(id) on delete restrict;
create index if not exists products_branch_id_idx on public.products (branch_id) where branch_id is not null;

-- 2) Código único: entre los de todos los locales, y dentro de cada local
alter table public.products drop constraint if exists products_company_id_code_key;
create unique index if not exists products_code_all_branches on public.products (company_id, code) where branch_id is null;
create unique index if not exists products_code_per_branch on public.products (company_id, branch_id, code) where branch_id is not null;

create or replace function public.products_branch_scope_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_branch_name text;
  v_source_branch uuid;
begin
  if new.branch_id is null then
    -- Con la pantalla prendida, lo que crean create_product / import_products queda en el local activo.
    if tg_op = 'INSERT' and nullif(current_setting('patagonia.product_branch', true), '') is not null
       and exists (select 1 from public.companies where id = new.company_id and features @> array['productos_por_local']) then
      new.branch_id := current_setting('patagonia.product_branch', true)::uuid;
    end if;
  end if;

  if new.branch_id is not null then
    select name into v_branch_name from public.branches where id = new.branch_id and company_id = new.company_id;
    if v_branch_name is null then
      raise exception 'Sucursal inválida';
    end if;
    if exists (select 1 from public.products
               where company_id = new.company_id and code = new.code and branch_id is null and id <> new.id) then
      raise exception 'El código % ya es de un producto de todos los locales', new.code;
    end if;
  elsif exists (select 1 from public.products
                where company_id = new.company_id and code = new.code and branch_id is not null and id <> new.id) then
    raise exception 'El código % ya lo usa un producto de un solo local', new.code;
  end if;

  -- Una presentación (111) tiene que estar donde está su principal.
  if new.stock_source_id is not null then
    select branch_id into v_source_branch from public.products where id = new.stock_source_id;
    if v_source_branch is not null and v_source_branch is distinct from new.branch_id then
      raise exception 'La presentación tiene que ser del mismo local que su producto principal';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.products_branch_scope_guard() from public, anon, authenticated;

drop trigger if exists products_branch_scope_guard on public.products;
create trigger products_branch_scope_guard
before insert or update of code, branch_id, stock_source_id on public.products
for each row execute function public.products_branch_scope_guard();

-- 3) Stock solo en su local
create or replace function public.inventory_movements_product_branch()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_branch uuid;
  v_name text;
begin
  select branch_id, name into v_branch, v_name from public.products where id = new.product_id;
  if v_branch is not null and v_branch <> new.branch_id then
    raise exception 'El producto % es solo de otro local', v_name;
  end if;
  return new;
end;
$$;

revoke all on function public.inventory_movements_product_branch() from public, anon, authenticated;

drop trigger if exists inventory_movements_product_branch on public.inventory_movements;
create trigger inventory_movements_product_branch
before insert on public.inventory_movements
for each row execute function public.inventory_movements_product_branch();

-- 4) Vistas
do $mig$
declare
  v_def text := pg_get_viewdef('public.products_with_stock'::regclass);
begin
  if position('p.branch_id' in v_def) > 0 then return; end if;
  if position('WHERE ((b.company_id = p.company_id)' in v_def) = 0 then
    raise exception 'products_with_stock no tiene la forma esperada';
  end if;
  execute 'create or replace view public.products_with_stock as '
    || replace(rtrim(v_def, '; '), 'WHERE ((b.company_id = p.company_id)',
               'WHERE ((p.branch_id IS NULL) OR (p.branch_id = b.id)) AND ((b.company_id = p.company_id)');
end
$mig$;

do $mig$
declare
  v_def text := pg_get_viewdef('public.products_price_list'::regclass);
begin
  if position('branch_id' in v_def) > 0 then return; end if;
  if position(E'\n   FROM products' in v_def) = 0 then
    raise exception 'products_price_list no tiene la forma esperada';
  end if;
  execute 'create or replace view public.products_price_list as '
    || replace(rtrim(v_def, '; '), E'\n   FROM products', E',\n    branch_id\n   FROM products');
end
$mig$;

-- 5) Alta e importación: avisan el local activo; la importación busca el código solo entre los que ve ese local
do $mig$
declare
  v_sig text;
  v_def text;
begin
  foreach v_sig in array array['public.create_product(uuid,text,text,text,numeric,numeric,numeric,uuid)',
                               'public.import_products(uuid,jsonb,boolean)']
  loop
    v_def := pg_get_functiondef(v_sig::regprocedure);
    if position('patagonia.product_branch' in v_def) > 0 then continue; end if;
    -- Las funciones aplicadas desde Windows tienen fin de línea \r\n.
    if v_def !~ E'\r?\nbegin\r?\n' then raise exception '% no tiene la forma esperada', v_sig; end if;
    v_def := regexp_replace(v_def, E'(\r?\nbegin\r?\n)',
      E'\\1  perform set_config(''patagonia.product_branch'', coalesce(p_branch_id::text, ''''), true);\n');
    execute v_def;
  end loop;

  v_def := pg_get_functiondef('public.import_products(uuid,jsonb,boolean)'::regprocedure);
  if position('branch_id = p_branch_id)' in v_def) = 0 then
    if position('where company_id = v_company_id and lower(code) = lower(v_code)' in v_def) = 0 then
      raise exception 'import_products no tiene la búsqueda por código esperada';
    end if;
    execute replace(v_def, 'where company_id = v_company_id and lower(code) = lower(v_code)',
      'where company_id = v_company_id and lower(code) = lower(v_code) and (branch_id is null or branch_id = p_branch_id)');
  end if;
end
$mig$;

-- 6) IVA por código: con p_branch_id, solo los productos que ve ese local
do $mig$
declare
  v_def text;
begin
  if to_regprocedure('public.set_products_vat_rate(uuid[],text[],numeric,uuid)') is not null then return; end if;
  v_def := pg_get_functiondef('public.set_products_vat_rate(uuid[],text[],numeric)'::regprocedure);
  if position('code = any(coalesce(p_codes, ''{}''))' in v_def) = 0 then
    raise exception 'set_products_vat_rate no tiene la forma esperada';
  end if;
  v_def := regexp_replace(v_def, 'p_rate numeric DEFAULT NULL::numeric\)',
                          'p_rate numeric DEFAULT NULL::numeric, p_branch_id uuid DEFAULT NULL::uuid)');
  v_def := replace(v_def, 'code = any(coalesce(p_codes, ''{}''))',
    '(code = any(coalesce(p_codes, ''{}'')) and (p_branch_id is null or branch_id is null or branch_id = p_branch_id))');
  drop function public.set_products_vat_rate(uuid[], text[], numeric);
  execute v_def;
end
$mig$;

revoke all on function public.set_products_vat_rate(uuid[], text[], numeric, uuid) from public, anon;
grant execute on function public.set_products_vat_rate(uuid[], text[], numeric, uuid) to authenticated;

-- 7) La pantalla a pedido
do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''productos_por_local''' in v_def) > 0 then return; end if;
  if position('''pedidos_tienda''' in v_def) = 0 then raise exception 'set_company_feature no tiene la lista esperada'; end if;
  execute replace(v_def, '''pedidos_tienda''', '''pedidos_tienda'', ''productos_por_local''');
end
$mig$;

insert into public.schema_migrations (version) values ('242_productos_por_local') on conflict do nothing;
