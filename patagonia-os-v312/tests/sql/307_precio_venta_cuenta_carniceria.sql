begin;

insert into companies (id, name, client_number, plan, features) values
 ('00000000-0000-0000-0000-0000000306c1', 'Carnicería prueba 306', 9306, 'full', array['ventas_detalle']);
insert into branches (id, company_id, name) values
 ('00000000-0000-0000-0000-0000000306b1', '00000000-0000-0000-0000-0000000306c1', 'Local');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000306a1', 'dueno@306');
insert into profiles (id, company_id, branch_id, full_name, role) values
 ('00000000-0000-0000-0000-0000000306a1', '00000000-0000-0000-0000-0000000306c1', '00000000-0000-0000-0000-0000000306b1', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
 ('00000000-0000-0000-0000-0000000306f1', '00000000-0000-0000-0000-0000000306c1', '306', 'Asado', 'kg', 1000, 5000);
insert into customers (id, company_id, branch_id, name) values
 ('00000000-0000-0000-0000-0000000306d1', '00000000-0000-0000-0000-0000000306c1', '00000000-0000-0000-0000-0000000306b1', 'Cliente');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000306a1', true);
select public.create_butcher_charge_with_items(
 '00000000-0000-0000-0000-0000000306d1', '00000000-0000-0000-0000-0000000306b1', current_date,
 '[{"product_id":"00000000-0000-0000-0000-0000000306f1","quantity":2,"unit_price":4500}]',
 'precio elegido', -500, '');
select public.create_butcher_charge_with_items(
 '00000000-0000-0000-0000-0000000306d1', '00000000-0000-0000-0000-0000000306b1', current_date,
 '[{"product_id":"00000000-0000-0000-0000-0000000306f1","quantity":1}]',
 'precio habitual', 0, '');
reset role;

do $$
declare v numeric;
begin
 select amount into v from customer_charges where reason = 'precio elegido';
 if v <> 8500 then raise exception 'Total con descuento incorrecto: %', v; end if;
 select unit_price into v from customer_charge_items i join customer_charges c on c.id = i.charge_id where c.reason = 'precio elegido';
 if v <> 4500 then raise exception 'Precio histórico incorrecto: %', v; end if;
 select line_total into v from customer_charge_items i join customer_charges c on c.id = i.charge_id where c.reason = 'precio elegido';
 if v <> 9000 then raise exception 'Importe de renglón incorrecto: %', v; end if;
 select price_retail into v from products where code = '306';
 if v <> 5000 then raise exception 'Cambió el precio habitual: %', v; end if;
 select amount into v from customer_charges where reason = 'precio habitual';
 if v <> 5000 then raise exception 'La venta siguiente no tomó el precio habitual: %', v; end if;
 select sum(quantity) into v from inventory_movements where product_id = '00000000-0000-0000-0000-0000000306f1' and movement_type = 'venta_cuenta_corriente';
 if v <> -3 then raise exception 'Descuento de stock incorrecto: %', v; end if;
end $$;
rollback;
