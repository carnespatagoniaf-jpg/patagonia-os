-- Pruebas de la migración 290: historial de costos, margen por categoría, plazo de proveedor y price_check. Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan) values
  ('00000000-0000-0000-0000-0000000e2901', 'Carnicería 290', 99290, 'full'),
  ('00000000-0000-0000-0000-0000000e2902', 'Otra 290', 99291, 'full');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e290a', '00000000-0000-0000-0000-0000000e2901', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000e2905', 'duenio@290'), ('00000000-0000-0000-0000-0000000e2906', 'encargado@290');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2905', '00000000-0000-0000-0000-0000000e2901', '00000000-0000-0000-0000-0000000e290a', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000e2906', '00000000-0000-0000-0000-0000000e2901', '00000000-0000-0000-0000-0000000e290a', 'Encargado', 'manager');
insert into product_categories (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e2910', '00000000-0000-0000-0000-0000000e2901', 'Vaca'),
  ('00000000-0000-0000-0000-0000000e2911', '00000000-0000-0000-0000-0000000e2902', 'De otra empresa');
insert into products (id, company_id, code, name, unit, cost, price_retail, category_id) values
  ('00000000-0000-0000-0000-0000000e2920', '00000000-0000-0000-0000-0000000e2901', '1', 'Asado', 'kg', 9000, 16000, '00000000-0000-0000-0000-0000000e2910'),
  ('00000000-0000-0000-0000-0000000e2921', '00000000-0000-0000-0000-0000000e2901', '2', 'Pollo', 'kg', 3000, 4500, null);
insert into suppliers (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e2930', '00000000-0000-0000-0000-0000000e2901', 'Granja'),
  ('00000000-0000-0000-0000-0000000e2931', '00000000-0000-0000-0000-0000000e2902', 'Ajeno');

-- Asado: se cambió el precio ayer y hoy subió el costo de 9.000 a 10.000.
update products set price_retail = 16500 where id = '00000000-0000-0000-0000-0000000e2920';
update product_price_history set changed_at = now() - interval '1 day' where product_id = '00000000-0000-0000-0000-0000000e2920';
update products set cost = 10000 where id = '00000000-0000-0000-0000-0000000e2920';
-- El mismo costo otra vez no deja historial.
update products set cost = 10000 where id = '00000000-0000-0000-0000-0000000e2920';
update product_cost_history set changed_at = now() where product_id = '00000000-0000-0000-0000-0000000e2920';

-- Pollo: comprado a 3.000 hace 70 días y a 3.300 hoy; el precio nunca cambió.
insert into purchases (id, company_id, branch_id, supplier_id, purchase_date, total, created_by) values
  ('00000000-0000-0000-0000-0000000e2940', '00000000-0000-0000-0000-0000000e2901', '00000000-0000-0000-0000-0000000e290a', '00000000-0000-0000-0000-0000000e2930', current_date - 70, 30000, '00000000-0000-0000-0000-0000000e2905'),
  ('00000000-0000-0000-0000-0000000e2941', '00000000-0000-0000-0000-0000000e2901', '00000000-0000-0000-0000-0000000e290a', '00000000-0000-0000-0000-0000000e2930', current_date, 33000, '00000000-0000-0000-0000-0000000e2905');
insert into purchase_items (purchase_id, product_id, quantity, unit, unit_price, line_total) values
  ('00000000-0000-0000-0000-0000000e2940', '00000000-0000-0000-0000-0000000e2921', 10, 'kg', 3000, 30000),
  ('00000000-0000-0000-0000-0000000e2941', '00000000-0000-0000-0000-0000000e2921', 10, 'kg', 3300, 33000);

do $$
begin
  if (select count(*) from product_cost_history where product_id = '00000000-0000-0000-0000-0000000e2920') <> 1 then
    raise exception 'el historial de costos tenía que tener 1 cambio';
  end if;
end
$$;

set local role authenticated;

do $$
declare
  r record;
  v_failed boolean;
begin
  -- Encargado: no ve costos ni carga márgenes ni plazos.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2906', true);
  v_failed := false;
  begin perform * from public.price_check(); exception when others then v_failed := true; end;
  if not v_failed then raise exception 'el encargado no tenía que ver price_check'; end if;
  v_failed := false;
  begin perform public.set_profit_target(null, 40); exception when others then v_failed := true; end;
  if not v_failed then raise exception 'el encargado no tenía que cargar margen'; end if;
  v_failed := false;
  begin perform public.set_supplier_payment_term('00000000-0000-0000-0000-0000000e2930', 15); exception when others then v_failed := true; end;
  if not v_failed then raise exception 'el encargado no tenía que cargar plazo'; end if;

  -- Dueño.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2905', true);

  select * into r from public.price_check() where product_id = '00000000-0000-0000-0000-0000000e2920';
  if r.cost <> 10000 or r.cost_before is distinct from 9000 or r.price <> 16500 or r.category_name <> 'Vaca' then
    raise exception 'Asado: esperaba costo 10000, antes 9000 y precio 16500; dio %, %, %', r.cost, r.cost_before, r.price;
  end if;
  select * into r from public.price_check() where product_id = '00000000-0000-0000-0000-0000000e2921';
  if r.buy_now is distinct from 3300 or r.buy_before is distinct from 3000 or r.cost_before is not null then
    raise exception 'Pollo: esperaba compra 3300 y antes 3000; dio % y %', r.buy_now, r.buy_before;
  end if;
  if (select count(*) from public.price_check()) <> 2 then
    raise exception 'price_check tenía que dar solo los 2 productos de la empresa';
  end if;

  -- Margen general y por categoría; cargar otra vez reemplaza; null lo saca.
  perform public.set_profit_target(null, 35);
  perform public.set_profit_target('00000000-0000-0000-0000-0000000e2910', 40);
  perform public.set_profit_target('00000000-0000-0000-0000-0000000e2910', 45);
  if (select count(*) from public.profit_targets) <> 2
     or (select margin from public.profit_targets where category_id = '00000000-0000-0000-0000-0000000e2910') <> 45 then
    raise exception 'los márgenes no quedaron bien';
  end if;
  perform public.set_profit_target(null, null);
  if (select count(*) from public.profit_targets) <> 1 then
    raise exception 'sacar el margen general no funcionó';
  end if;
  v_failed := false;
  begin perform public.set_profit_target('00000000-0000-0000-0000-0000000e2911', 40); exception when others then v_failed := true; end;
  if not v_failed then raise exception 'no tenía que aceptar una categoría de otra empresa'; end if;

  -- Plazo del proveedor.
  perform public.set_supplier_payment_term('00000000-0000-0000-0000-0000000e2930', 15);
  if (select payment_term_days from public.suppliers where id = '00000000-0000-0000-0000-0000000e2930') <> 15 then
    raise exception 'el plazo no quedó guardado';
  end if;
  v_failed := false;
  begin perform public.set_supplier_payment_term('00000000-0000-0000-0000-0000000e2931', 15); exception when others then v_failed := true; end;
  if not v_failed then raise exception 'no tenía que cambiar un proveedor de otra empresa'; end if;
end
$$;

rollback;
