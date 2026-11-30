-- Pruebas de la migración 242 (productos propios de cada local). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000c2421', 'Dos locales 242', 9242, 'full', array['productos_por_local']),
  ('00000000-0000-0000-0000-0000000c2422', 'Sin pantalla 242', 9243, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000c242a', '00000000-0000-0000-0000-0000000c2421', 'Gama'),
  ('00000000-0000-0000-0000-0000000c242b', '00000000-0000-0000-0000-0000000c2421', 'Talar'),
  ('00000000-0000-0000-0000-0000000c242c', '00000000-0000-0000-0000-0000000c2422', 'Único');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000c2425', 'duenio@242'), ('00000000-0000-0000-0000-0000000c2426', 'otro@242');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000c2425', '00000000-0000-0000-0000-0000000c2421', '00000000-0000-0000-0000-0000000c242a', 'Dueño', 'admin'),
  ('00000000-0000-0000-0000-0000000c2426', '00000000-0000-0000-0000-0000000c2422', '00000000-0000-0000-0000-0000000c242c', 'Otro', 'admin');
-- Un producto de antes: de todos los locales.
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000c2428', '00000000-0000-0000-0000-0000000c2421', '900', 'Carbón', 'unit', 1000, 2000);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000c2425', true);

do $$
declare
  v_res jsonb;
  v_gama uuid := '00000000-0000-0000-0000-0000000c242a';
  v_talar uuid := '00000000-0000-0000-0000-0000000c242b';
  v_id uuid;
  v_n int;
begin
  -- 1. Gama importa su lista: queda solo en Gama.
  v_res := public.import_products(v_gama, '[{"code":"1","name":"Costilla","price_retail":24750},{"code":"2","name":"Vacío","price_retail":26600}]'::jsonb, true);
  if (v_res->>'created')::int <> 2 then raise exception 'Gama: esperaba 2 creados, %', v_res; end if;
  if (select count(*) from products_price_list where branch_id = v_gama) <> 2 then
    raise exception 'los productos de Gama no quedaron en Gama';
  end if;

  -- 2. Talar importa otra lista con los mismos códigos: crea los suyos, no pisa los de Gama.
  v_res := public.import_products(v_talar, '[{"code":"1","name":"Nalga","price_retail":30000},{"code":"900","name":"Carbón bolsa","price_retail":2500}]'::jsonb, true);
  if (v_res->>'created')::int <> 1 or (v_res->>'updated')::int <> 1 then raise exception 'Talar: esperaba 1 creado y 1 actualizado (el de todos), %', v_res; end if;
  if (select name from products_price_list where branch_id = v_gama and code = '1') <> 'Costilla' then raise exception 'Talar pisó el producto de Gama'; end if;
  if (select name from products_price_list where branch_id = v_talar and code = '1') <> 'Nalga' then raise exception 'no se creó el de Talar'; end if;

  -- 3. Cada local ve los suyos y los de todos.
  select count(*) into v_n from products_with_stock where branch_id = v_gama;
  if v_n <> 3 then raise exception 'Gama debería ver 3 (2 suyos + 1 de todos), ve %', v_n; end if;
  select count(*) into v_n from products_with_stock where branch_id = v_talar;
  if v_n <> 2 then raise exception 'Talar debería ver 2 (1 suyo + 1 de todos), ve %', v_n; end if;
  select count(*) into v_n from products_price_list where branch_id = v_talar;
  if v_n <> 1 then raise exception 'products_price_list no trae el local'; end if;

  -- 4. Alta desde Stock en Talar: queda en Talar; el código repetido dentro del local, no.
  v_res := public.create_product(v_talar, '2', 'Matambre', 'kg', 100, 200, 0, null);
  if (select branch_id from products_price_list where id = (v_res->>'id')::uuid) <> v_talar then raise exception 'el alta no quedó en Talar'; end if;
  begin
    perform public.create_product(v_talar, '2', 'Otro', 'kg', 100, 200, 0, null);
    raise exception 'aceptó un código repetido en el mismo local';
  exception when unique_violation then null;
  end;

  -- 5. Un código de todos los locales no se puede repetir en un local.
  begin
    perform public.create_product(v_gama, '900', 'Carbón Gama', 'unit', 100, 200, 0, null);
    raise exception 'aceptó en un local el código de un producto de todos';
  exception when raise_exception then
    if sqlerrm not like 'El código 900 ya es de un producto de todos los locales' then raise; end if;
  end;

  -- 6. No se mueve stock de un producto de Gama en Talar.
  select id into v_id from products_price_list where branch_id = v_gama and code = '1';
  begin
    perform public.adjust_product_stock(v_talar, v_id, 5, 'prueba');
    raise exception 'movió stock de un producto de Gama en Talar';
  exception when raise_exception then
    if sqlerrm not like 'El producto % es solo de otro local' then raise; end if;
  end;

  -- 7. IVA por código con local: solo el de ese local.
  v_n := public.set_products_vat_rate(null, array['1'], 21, v_talar);
  if v_n <> 1 then raise exception 'IVA por código cambió % productos, esperaba 1', v_n; end if;
  if (select vat_rate from products_price_list where branch_id = v_gama and code = '1') is not null then raise exception 'el IVA tocó el de Gama'; end if;
  -- Llamada vieja (3 argumentos con nombre) sigue andando.
  v_n := public.set_products_vat_rate(p_product_ids => array[v_id], p_rate => 10.5);
  if v_n <> 1 then raise exception 'la llamada vieja de IVA no anduvo'; end if;
end $$;

-- 8. Una empresa sin la pantalla: todo como siempre (de todos los locales, código único por empresa).
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000c2426', true);
do $$
declare v_res jsonb;
begin
  v_res := public.import_products('00000000-0000-0000-0000-0000000c242c', '[{"code":"1","name":"Asado"}]'::jsonb, true);
  if (select branch_id from products_price_list where company_id = '00000000-0000-0000-0000-0000000c2422' and code = '1') is not null then
    raise exception 'sin la pantalla el producto no tendría que tener local';
  end if;
  v_res := public.import_products('00000000-0000-0000-0000-0000000c242c', '[{"code":"1","name":"Asado de tira"}]'::jsonb, true);
  if (v_res->>'updated')::int <> 1 then raise exception 'sin la pantalla, reimportar tiene que actualizar: %', v_res; end if;
end $$;

rollback;
