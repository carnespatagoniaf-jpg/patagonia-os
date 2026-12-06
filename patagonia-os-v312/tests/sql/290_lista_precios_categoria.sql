-- Pruebas de la migración 290 (products_price_list trae la categoría). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000290a1', 'Lista 290', 9901, 'estandar', '{}'),
  ('00000000-0000-0000-0000-0000000290b1', 'Otra 290', 9902, 'estandar', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000290a2', '00000000-0000-0000-0000-0000000290a1', 'Local');
insert into product_categories (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000290c1', '00000000-0000-0000-0000-0000000290a1', 'Vacuno'),
  ('00000000-0000-0000-0000-0000000290c2', '00000000-0000-0000-0000-0000000290b1', 'Ajena');
insert into products (id, company_id, code, name, unit, cost, price_retail, category_id) values
  ('00000000-0000-0000-0000-000000290001', '00000000-0000-0000-0000-0000000290a1', '1', 'Vacío', 'kg', 0, 20000, '00000000-0000-0000-0000-0000000290c1'),
  ('00000000-0000-0000-0000-000000290002', '00000000-0000-0000-0000-0000000290a1', '2', 'Carbón', 'unit', 0, 5000, null),
  ('00000000-0000-0000-0000-000000290003', '00000000-0000-0000-0000-0000000290b1', '1', 'Ajeno', 'kg', 0, 1, '00000000-0000-0000-0000-0000000290c2');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000290a3', 'cajero@290');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000290a3', '00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', 'Cajero', 'cashier');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000290a3', true);

do $t$
declare
  v_count int;
  v_cat uuid;
begin
  -- El cajero ve la categoría de sus productos, y solo los de su empresa.
  select count(*) into v_count from public.products_price_list;
  if v_count <> 2 then raise exception 'esperaba 2 productos, vi %', v_count; end if;
  select category_id into v_cat from public.products_price_list where code = '1';
  if v_cat is distinct from '00000000-0000-0000-0000-0000000290c1'::uuid then raise exception 'categoría mal: %', v_cat; end if;
  select category_id into v_cat from public.products_price_list where code = '2';
  if v_cat is not null then raise exception 'sin categoría debería ser null'; end if;
  -- Y lee los nombres de sus categorías (no las de otra empresa).
  select count(*) into v_count from public.product_categories;
  if v_count <> 1 then raise exception 'esperaba 1 categoría, vi %', v_count; end if;
end
$t$;

rollback;
