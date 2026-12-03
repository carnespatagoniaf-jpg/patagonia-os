-- Pruebas de la migración 272 (saldo de stock guardado). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan) values
  ('00000000-0000-0000-0000-0000000e2721', 'Carnicería 272', 92721, 'full'),
  ('00000000-0000-0000-0000-0000000e2731', 'Otra 272', 92731, 'full');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e2722', '00000000-0000-0000-0000-0000000e2721', 'Centro'),
  ('00000000-0000-0000-0000-0000000e2723', '00000000-0000-0000-0000-0000000e2721', 'Norte'),
  ('00000000-0000-0000-0000-0000000e2732', '00000000-0000-0000-0000-0000000e2731', 'Única');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000e2724', 'duenio@c272'), ('00000000-0000-0000-0000-0000000e2734', 'duenio@o272');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2724', '00000000-0000-0000-0000-0000000e2721', '00000000-0000-0000-0000-0000000e2722', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000e2734', '00000000-0000-0000-0000-0000000e2731', '00000000-0000-0000-0000-0000000e2732', 'Dueño O', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000e272a', '00000000-0000-0000-0000-0000000e2721', '1', 'Asado', 'kg', 10000, 15000),
  ('00000000-0000-0000-0000-0000000e272b', '00000000-0000-0000-0000-0000000e2721', '2', 'Vacío', 'kg', 11000, 16000),
  ('00000000-0000-0000-0000-0000000e273a', '00000000-0000-0000-0000-0000000e2731', '1', 'Asado O', 'kg', 9000, 14000);

do $$
declare
  c constant uuid := '00000000-0000-0000-0000-0000000e2721';
  centro constant uuid := '00000000-0000-0000-0000-0000000e2722';
  norte constant uuid := '00000000-0000-0000-0000-0000000e2723';
  asado constant uuid := '00000000-0000-0000-0000-0000000e272a';
  vacio constant uuid := '00000000-0000-0000-0000-0000000e272b';
  v_qty numeric;
  v_diff int;
  v_id uuid;
begin
  -- Varios movimientos en una sola sentencia (como una venta con varias líneas).
  insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
    (c, centro, asado, 'adjustment', 50, 'inicial'),
    (c, centro, asado, 'sale', -2.5, 'venta'),
    (c, centro, vacio, 'adjustment', 10, 'inicial'),
    (c, norte, asado, 'adjustment', 7, 'inicial');
  insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
    ('00000000-0000-0000-0000-0000000e2731', '00000000-0000-0000-0000-0000000e2732', '00000000-0000-0000-0000-0000000e273a', 'adjustment', 99, 'inicial');

  select quantity into v_qty from stock_balances where company_id = c and branch_id = centro and product_id = asado;
  if v_qty is distinct from 47.5 then raise exception 'Asado Centro: esperaba 47.5, dio %', v_qty; end if;

  -- Una sentencia aparte, cambiar y borrar.
  insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason)
    values (c, centro, vacio, 'sale', -1.25, 'venta') returning id into v_id;
  update inventory_movements set quantity = -3 where id = v_id;
  update inventory_movements set branch_id = norte where id = v_id;
  select quantity into v_qty from stock_balances where company_id = c and branch_id = centro and product_id = vacio;
  if v_qty is distinct from 10 then raise exception 'Vacío Centro: esperaba 10, dio %', v_qty; end if;
  select quantity into v_qty from stock_balances where company_id = c and branch_id = norte and product_id = vacio;
  if v_qty is distinct from -3 then raise exception 'Vacío Norte: esperaba -3, dio %', v_qty; end if;
  delete from inventory_movements where id = v_id;
  select quantity into v_qty from stock_balances where company_id = c and branch_id = norte and product_id = vacio;
  if v_qty is distinct from 0 then raise exception 'Vacío Norte después de borrar: esperaba 0, dio %', v_qty; end if;

  -- El saldo guardado coincide con sumar todo el historial, en toda la base.
  select count(*) into v_diff from (
    select company_id, branch_id, product_id, sum(quantity) q from inventory_movements group by 1, 2, 3
  ) m full join stock_balances b using (company_id, branch_id, product_id)
  where coalesce(m.q, 0) <> coalesce(b.quantity, 0);
  if v_diff <> 0 then raise exception 'Saldos que no coinciden con los movimientos: %', v_diff; end if;

  -- La vista sigue mostrando solo la empresa del usuario.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2724', true);
  select count(*) into v_diff from current_stock where company_id <> c;
  if v_diff <> 0 then raise exception 'current_stock muestra otras empresas'; end if;
  select quantity into v_qty from current_stock where branch_id = norte and product_id = asado;
  if v_qty is distinct from 7 then raise exception 'current_stock Asado Norte: esperaba 7, dio %', v_qty; end if;
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

-- Nadie escribe el saldo a mano.
set local role authenticated;
do $$
begin
  begin
    insert into public.stock_balances (company_id, branch_id, product_id, quantity) values
      ('00000000-0000-0000-0000-0000000e2721', '00000000-0000-0000-0000-0000000e2722', '00000000-0000-0000-0000-0000000e272a', 1000);
    raise exception 'Un usuario pudo escribir en stock_balances';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

rollback;
