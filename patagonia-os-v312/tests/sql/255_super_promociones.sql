-- Pruebas de la migración 255 (promociones y productos por proveedor). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2551', 'Súper 255', 92551, 'full', '{sistema_supermercado}'),
  ('00000000-0000-0000-0000-0000000d2552', 'Otro 255', 92552, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2553', '00000000-0000-0000-0000-0000000d2551', 'Sucursal 1'),
  ('00000000-0000-0000-0000-0000000d2554', '00000000-0000-0000-0000-0000000d2552', 'Única');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2555', 'encargado@super255'), ('00000000-0000-0000-0000-0000000d2556', 'cajera@super255'),
  ('00000000-0000-0000-0000-0000000d2557', 'duenio@otro255');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2555', '00000000-0000-0000-0000-0000000d2551', '00000000-0000-0000-0000-0000000d2553', 'Encargado', 'manager'),
  ('00000000-0000-0000-0000-0000000d2556', '00000000-0000-0000-0000-0000000d2551', '00000000-0000-0000-0000-0000000d2553', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d2557', '00000000-0000-0000-0000-0000000d2552', '00000000-0000-0000-0000-0000000d2554', 'Dueño', 'owner');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2558', '00000000-0000-0000-0000-0000000d2551', 'Banco X débito', 'card');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2559', '00000000-0000-0000-0000-0000000d2551', '2001', 'Gaseosa 2,25 L', 'unit', 1200, 2000),
  ('00000000-0000-0000-0000-0000000d255a', '00000000-0000-0000-0000-0000000d2552', '9', 'De otra empresa', 'unit', 1, 2);
insert into suppliers (id, company_id, name) values ('00000000-0000-0000-0000-0000000d255b', '00000000-0000-0000-0000-0000000d2551', 'Distribuidora');
insert into purchases (id, company_id, branch_id, supplier_id, purchase_date, total, created_by) values
  ('00000000-0000-0000-0000-0000000d255c', '00000000-0000-0000-0000-0000000d2551', '00000000-0000-0000-0000-0000000d2553', '00000000-0000-0000-0000-0000000d255b', current_date - 3, 12000, '00000000-0000-0000-0000-0000000d2555');
insert into purchase_items (purchase_id, product_id, description, quantity, unit, unit_price, line_total) values
  ('00000000-0000-0000-0000-0000000d255c', '00000000-0000-0000-0000-0000000d2559', 'Gaseosa', 10, 'unit', 1200, 12000);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2555', true);
do $$
declare v uuid;
begin
  v := public.save_promotion(null, '{"name":"2x1 gaseosas","kind":"nxm","n":2,"m":1,"product_ids":["00000000-0000-0000-0000-0000000d2559"],"weekdays":[3]}');
  if (select kind from promotions where id = v) <> 'nxm' or (select weekdays from promotions where id = v) <> '{3}' then raise exception 'no se guardó la promo'; end if;
  perform public.save_promotion(null, '{"name":"Miércoles 20% Banco X","kind":"payment_pct","pct":20,"cap":5000,"account_id":"00000000-0000-0000-0000-0000000d2558"}');
  -- Mal armadas: la base las frena.
  begin
    perform public.save_promotion(null, '{"name":"3x5","kind":"nxm","n":3,"m":5,"product_ids":["00000000-0000-0000-0000-0000000d2559"]}');
    raise exception 'aceptó un 3x5';
  exception when check_violation then null;
  end;
  begin
    perform public.save_promotion(null, '{"name":"2x1 de todo","kind":"nxm","n":2,"m":1}');
    raise exception 'aceptó un 2x1 sin productos';
  exception when raise_exception then if sqlerrm = 'aceptó un 2x1 sin productos' then raise; end if;
  end;
  begin
    perform public.save_promotion(null, '{"name":"ajena","kind":"pct","pct":10,"product_ids":["00000000-0000-0000-0000-0000000d255a"]}');
    raise exception 'aceptó un producto de otra empresa';
  exception when raise_exception then if sqlerrm = 'aceptó un producto de otra empresa' then raise; end if;
  end;
  perform public.set_promotion_active(v, false);
  if (select active from promotions where id = v) then raise exception 'no se apagó'; end if;
  -- Productos del proveedor.
  if (select count(*) from public.products_by_supplier('00000000-0000-0000-0000-0000000d255b')) <> 1 then raise exception 'productos por proveedor'; end if;
end $$;

-- La cajera las ve (la caja las aplica) pero no las arma.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2556', true);
do $$
begin
  if (select count(*) from promotions) <> 2 then raise exception 'la cajera no ve las promociones'; end if;
  begin
    perform public.save_promotion(null, '{"name":"x","kind":"pct","pct":10}');
    raise exception 'la cajera armó una promo';
  exception when raise_exception then if sqlerrm = 'la cajera armó una promo' then raise; end if;
  end;
end $$;

-- Otra empresa no las ve.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2557', true);
do $$
begin
  if (select count(*) from promotions) <> 0 then raise exception 'otra empresa ve las promociones'; end if;
  if (select count(*) from public.products_by_supplier('00000000-0000-0000-0000-0000000d255b')) <> 0 then raise exception 'otra empresa ve compras ajenas'; end if;
end $$;

reset role;
select 'ok 255_super_promociones';
rollback;
