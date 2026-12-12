-- Pruebas de la migración 263 (compras finas). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2631', 'Súper 263', 92632, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2631', 'Centro'),
  ('00000000-0000-0000-0000-0000000d2642', '00000000-0000-0000-0000-0000000d2631', 'Norte');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2633', 'duenio@super263'),
  ('00000000-0000-0000-0000-0000000d2639', 'cajera@super263');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2633', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2639', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', 'Cajera', 'cashier');
insert into suppliers (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2634', '00000000-0000-0000-0000-0000000d2631', 'Distribuidora'),
  ('00000000-0000-0000-0000-0000000d2644', '00000000-0000-0000-0000-0000000d2631', 'Otro');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2635', '00000000-0000-0000-0000-0000000d2631', 'Efectivo', 'cash');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2636', '00000000-0000-0000-0000-0000000d2631', '1', 'Leche', 'unit', 600, 900),
  ('00000000-0000-0000-0000-0000000d2637', '00000000-0000-0000-0000-0000000d2631', '2', 'Yerba', 'unit', 1500, 2200),
  ('00000000-0000-0000-0000-0000000d2638', '00000000-0000-0000-0000-0000000d2631', '3', 'Fideos', 'unit', 500, 800);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2636', 'adjustment', 10, 'Inicial'),
  ('00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2642', '00000000-0000-0000-0000-0000000d2636', 'adjustment', 99, 'Otra sucursal');
-- Compra vieja a la Distribuidora (leche a 620) y otra a "Otro" (leche a 999): el último precio es por proveedor.
insert into purchases (id, company_id, branch_id, supplier_id, purchase_date, total, created_by) values
  ('00000000-0000-0000-0000-0000000d2651', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2634', current_date - 20, 6200, '00000000-0000-0000-0000-0000000d2633'),
  ('00000000-0000-0000-0000-0000000d2652', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2644', current_date - 2, 9990, '00000000-0000-0000-0000-0000000d2633');
insert into purchase_items (purchase_id, product_id, description, quantity, unit, unit_price, line_total) values
  ('00000000-0000-0000-0000-0000000d2651', '00000000-0000-0000-0000-0000000d2636', 'Leche', 10, 'unit', 620, 6200),
  ('00000000-0000-0000-0000-0000000d2652', '00000000-0000-0000-0000-0000000d2636', 'Leche', 10, 'unit', 999, 9990);
-- Ventas: 30 leches hace 20 días, 14 en los últimos 7 días, y una anulada que no cuenta. En la otra sucursal, no cuenta.
insert into pos_sales (id, company_id, branch_id, total, created_at, created_by) values
  ('00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', 27000, now() - interval '20 days', '00000000-0000-0000-0000-0000000d2633'),
  ('00000000-0000-0000-0000-0000000d2662', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', 12600, now() - interval '2 days', '00000000-0000-0000-0000-0000000d2633'),
  ('00000000-0000-0000-0000-0000000d2663', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2632', 900, now() - interval '1 day', '00000000-0000-0000-0000-0000000d2633'),
  ('00000000-0000-0000-0000-0000000d2664', '00000000-0000-0000-0000-0000000d2631', '00000000-0000-0000-0000-0000000d2642', 90000, now() - interval '1 day', '00000000-0000-0000-0000-0000000d2633');
update pos_sales set voided_at = now() where id = '00000000-0000-0000-0000-0000000d2663';
insert into pos_sale_items (sale_id, product_id, quantity, unit_price, line_total) values
  ('00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2636', 30, 900, 27000),
  ('00000000-0000-0000-0000-0000000d2662', '00000000-0000-0000-0000-0000000d2636', 14, 900, 12600),
  ('00000000-0000-0000-0000-0000000d2663', '00000000-0000-0000-0000-0000000d2636', 1, 900, 900),
  ('00000000-0000-0000-0000-0000000d2664', '00000000-0000-0000-0000-0000000d2636', 100, 900, 90000);

-- Lo mismo que hace la migración con las compras viejas (acá los datos se cargan después de la migración).
insert into supplier_products (company_id, supplier_id, product_id)
select distinct pu.company_id, pu.supplier_id, pi.product_id from purchase_items pi join purchases pu on pu.id = pi.purchase_id
where pu.company_id = '00000000-0000-0000-0000-0000000d2631' on conflict do nothing;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2633', true);

do $$
declare
  r record;
  v_order jsonb;
begin
  -- Orden abierta de 6 leches y 12 fideos a la Distribuidora: los fideos quedan como producto suyo (trigger).
  v_order := public.save_purchase_order(null, '00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2634', null, null,
    '[{"product_id":"00000000-0000-0000-0000-0000000d2636","quantity":6,"unit_price":620},{"product_id":"00000000-0000-0000-0000-0000000d2638","quantity":12,"unit_price":500}]');
  if not exists (select 1 from supplier_products where supplier_id = '00000000-0000-0000-0000-0000000d2634' and product_id = '00000000-0000-0000-0000-0000000d2638') then
    raise exception 'la orden no sumó el producto al proveedor';
  end if;
  -- La yerba se suma a mano, con bulto de 10 y código del proveedor; después se cambia el bulto.
  perform public.save_supplier_products('00000000-0000-0000-0000-0000000d2634', '[{"product_id":"00000000-0000-0000-0000-0000000d2637","pack_units":10,"supplier_code":"YB-1"}]');
  perform public.save_supplier_products('00000000-0000-0000-0000-0000000d2634', '[{"product_id":"00000000-0000-0000-0000-0000000d2637","pack_units":12}]');
  if (select pack_units from supplier_products where supplier_id = '00000000-0000-0000-0000-0000000d2634' and product_id = '00000000-0000-0000-0000-0000000d2637') <> 12 then raise exception 'no cambió el bulto'; end if;
  if (select supplier_code from supplier_products where supplier_id = '00000000-0000-0000-0000-0000000d2634' and product_id = '00000000-0000-0000-0000-0000000d2637') <> 'YB-1' then raise exception 'borró el código'; end if;
  perform public.set_supplier_ordering('00000000-0000-0000-0000-0000000d2634', 7, 2);
  if (select order_every_days from suppliers where id = '00000000-0000-0000-0000-0000000d2634') <> 7 then raise exception 'no guardó cada cuántos días'; end if;

  -- El sugerido: leche con stock 10, 44 vendidas en 28 días (14 en los últimos 7), 6 pedidas, último precio 620 (no 999).
  select * into r from public.purchase_suggestion('00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2634', 28)
  where product_id = '00000000-0000-0000-0000-0000000d2636';
  if r.stock <> 10 then raise exception 'stock: %', r.stock; end if;
  if r.sold_qty <> 44 then raise exception 'vendido: %', r.sold_qty; end if;
  if r.sold_last7 <> 14 then raise exception 'vendido 7 días: %', r.sold_last7; end if;
  if r.pending_qty <> 6 then raise exception 'pedido: %', r.pending_qty; end if;
  if r.last_cost <> 620 then raise exception 'último precio: %', r.last_cost; end if;
  if (select count(*) from public.purchase_suggestion('00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2634', 28)) <> 3 then
    raise exception 'no trajo los 3 productos del proveedor';
  end if;
  -- Sacar un producto del proveedor.
  perform public.save_supplier_products('00000000-0000-0000-0000-0000000d2634', '[{"product_id":"00000000-0000-0000-0000-0000000d2638","remove":true}]');
  if (select count(*) from public.purchase_suggestion('00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2634', 28)) <> 2 then raise exception 'no sacó el producto'; end if;
end $$;

-- La cajera no ve el sugerido (tiene costos) ni cambia proveedores.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2639', true);
do $$
begin
  begin
    perform public.purchase_suggestion('00000000-0000-0000-0000-0000000d2632', '00000000-0000-0000-0000-0000000d2634', 28);
    raise exception 'la cajera vio el sugerido';
  exception when raise_exception then if sqlerrm = 'la cajera vio el sugerido' then raise; end if;
  end;
  begin
    perform public.set_supplier_ordering('00000000-0000-0000-0000-0000000d2634', 1, 1);
    raise exception 'la cajera cambió el proveedor';
  exception when raise_exception then if sqlerrm = 'la cajera cambió el proveedor' then raise; end if;
  end;
end $$;

reset role;
select 'ok 263_super_compras_finas';
rollback;
