-- Pruebas de la migración 241 (con etiquetas de cajas, los envasados también restan unidad). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

-- Como Carplat: cajas escaneadas, envasados por etiqueta de balanza y un corte suelto con el contador apagado.
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000c2411', 'Frigorifico 241', 9995, 'basico', '{paquetes,etiquetas_caja}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000c2412', '00000000-0000-0000-0000-0000000c2411', 'Local');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000c2413', 'admin@frigo241');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000c2413', '00000000-0000-0000-0000-0000000c2411', '00000000-0000-0000-0000-0000000c2412', 'Admin', 'admin');
insert into products (id, company_id, code, name, unit, cost, price_retail, track_packages) values
  ('00000000-0000-0000-0000-0000000c2414', '00000000-0000-0000-0000-0000000c2411', '1', 'PLANCHA DE ASADO', 'kg', 0, 14900, true),
  ('00000000-0000-0000-0000-0000000c2415', '00000000-0000-0000-0000-0000000c2411', '2', 'LOMO (ENVASADO)', 'kg', 0, 19200, true),
  ('00000000-0000-0000-0000-0000000c2416', '00000000-0000-0000-0000-0000000c2411', '3', 'ROAST BEEF (KG)', 'kg', 0, 14300, false);
insert into pos_sales (id, company_id, branch_id, total, created_by) values
  ('00000000-0000-0000-0000-0000000c2417', '00000000-0000-0000-0000-0000000c2411', '00000000-0000-0000-0000-0000000c2412', 1, '00000000-0000-0000-0000-0000000c2413');

-- 1 caja escaneada + 1 caja cargada a mano; 2 envasados (uno con 1 etiqueta, otro renglón con 2); suelto con etiqueta.
insert into pos_sale_items (sale_id, product_id, quantity, unit_price, discount_amount, line_total, scale_ticket, scale_tickets) values
  ('00000000-0000-0000-0000-0000000c2417', '00000000-0000-0000-0000-0000000c2414', 10.1, 14900, 0, 150490, 'CAJA-2426012710108', null),
  ('00000000-0000-0000-0000-0000000c2417', '00000000-0000-0000-0000-0000000c2414', 8.34, 14900, 0, 124266, null, null),
  ('00000000-0000-0000-0000-0000000c2417', '00000000-0000-0000-0000-0000000c2415', 1.585, 19200, 0, 30432, null, 1),
  ('00000000-0000-0000-0000-0000000c2417', '00000000-0000-0000-0000-0000000c2415', 3.4, 19200, 0, 65280, null, 2),
  ('00000000-0000-0000-0000-0000000c2417', '00000000-0000-0000-0000-0000000c2416', 0.8, 14300, 0, 11440, null, 1);

do $$
declare a int; b int; c int;
begin
  select coalesce(sum(delta), 0) into a from public.product_package_moves where product_id = '00000000-0000-0000-0000-0000000c2414';
  select coalesce(sum(delta), 0) into b from public.product_package_moves where product_id = '00000000-0000-0000-0000-0000000c2415';
  select coalesce(sum(delta), 0) into c from public.product_package_moves where product_id = '00000000-0000-0000-0000-0000000c2416';
  if a <> -2 then raise exception 'cajas: restó % (tenían que ser 2)', a; end if;
  if b <> -3 then raise exception 'envasados: restó % (tenían que ser 3, una por etiqueta)', b; end if;
  if c <> 0 then raise exception 'suelto sin contador: restó % (no tenía que restar)', c; end if;
end $$;

-- Anular devuelve todo.
update pos_sales set voided_at = now(), voided_by = '00000000-0000-0000-0000-0000000c2413' where id = '00000000-0000-0000-0000-0000000c2417';
do $$
begin
  if (select coalesce(sum(delta), 0) from public.product_package_moves
      where product_id in ('00000000-0000-0000-0000-0000000c2414', '00000000-0000-0000-0000-0000000c2415')) <> 0 then
    raise exception 'anular no devolvió las unidades';
  end if;
end $$;

rollback;
