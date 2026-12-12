-- Pruebas de la migración 242 (la venta a cuenta también resta unidades). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000242c1', 'Prueba 242', 9242, 'full', '{paquetes,etiquetas_caja}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000242b1', '00000000-0000-0000-0000-0000000242c1', 'Local');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000242a1', 'dueno@242');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000242a1', '00000000-0000-0000-0000-0000000242c1', '00000000-0000-0000-0000-0000000242b1', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail, track_packages) values
  ('00000000-0000-0000-0000-000000242101', '00000000-0000-0000-0000-0000000242c1', '1', 'LOMO (ENVASADO)', 'kg', 0, 19200, true),
  ('00000000-0000-0000-0000-000000242102', '00000000-0000-0000-0000-0000000242c1', '2', 'HAMBURGUESAS (CAJA)', 'unit', 0, 5000, true),
  ('00000000-0000-0000-0000-000000242103', '00000000-0000-0000-0000-0000000242c1', '3', 'ROAST BEEF (KG)', 'kg', 0, 14300, false);
insert into customers (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-0000000242d1', '00000000-0000-0000-0000-0000000242c1', '00000000-0000-0000-0000-0000000242b1', 'Cliente');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000242a1', true);
-- 2 envasados escaneados (2 líneas por kilo), 3 cajas por unidad y un corte suelto sin contador.
select set_config('test.charge', (public.create_customer_charge_with_items(
  '00000000-0000-0000-0000-0000000242d1', '00000000-0000-0000-0000-0000000242b1', current_date,
  '[{"product_id":"00000000-0000-0000-0000-000000242101","quantity":1.585},
    {"product_id":"00000000-0000-0000-0000-000000242101","quantity":1.775},
    {"product_id":"00000000-0000-0000-0000-000000242102","quantity":3},
    {"product_id":"00000000-0000-0000-0000-000000242103","quantity":0.8}]', null, 0))->>'id', false);
reset role;

do $$
declare a int; b int; c int;
begin
  select coalesce(sum(delta), 0) into a from public.product_package_moves where product_id = '00000000-0000-0000-0000-000000242101';
  select coalesce(sum(delta), 0) into b from public.product_package_moves where product_id = '00000000-0000-0000-0000-000000242102';
  select coalesce(sum(delta), 0) into c from public.product_package_moves where product_id = '00000000-0000-0000-0000-000000242103';
  if a <> -2 then raise exception 'envasados: restó % (tenían que ser 2, uno por línea)', a; end if;
  if b <> -3 then raise exception 'por unidad: restó % (tenían que ser 3)', b; end if;
  if c <> 0 then raise exception 'suelto sin contador: restó % (no tenía que restar)', c; end if;
  if exists (select 1 from public.product_package_moves where product_id = '00000000-0000-0000-0000-000000242101'
             and (branch_id <> '00000000-0000-0000-0000-0000000242b1' or reference_id::text <> current_setting('test.charge'))) then
    raise exception 'el movimiento no quedó con el local o la venta';
  end if;
end $$;

-- Borrar la venta a cuenta devuelve todo.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000242a1', true);
select public.delete_customer_charge(current_setting('test.charge')::uuid);
reset role;
do $$
begin
  if (select coalesce(sum(delta), 0) from public.product_package_moves
      where product_id in ('00000000-0000-0000-0000-000000242101', '00000000-0000-0000-0000-000000242102')) <> 0 then
    raise exception 'borrar la venta no devolvió las unidades';
  end if;
end $$;

rollback;
