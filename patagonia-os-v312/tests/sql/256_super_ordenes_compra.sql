-- Pruebas de la migración 256 (órdenes de compra, recepción e inventario con lector). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2561', 'Súper 256', 92561, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2562', '00000000-0000-0000-0000-0000000d2561', 'Sucursal 1');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2563', 'encargado@super256'), ('00000000-0000-0000-0000-0000000d2564', 'cajera@super256');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2563', '00000000-0000-0000-0000-0000000d2561', '00000000-0000-0000-0000-0000000d2562', 'Encargado', 'manager'),
  ('00000000-0000-0000-0000-0000000d2564', '00000000-0000-0000-0000-0000000d2561', '00000000-0000-0000-0000-0000000d2562', 'Cajera', 'cashier');
insert into suppliers (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2565', '00000000-0000-0000-0000-0000000d2561', 'Distribuidora');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2566', '00000000-0000-0000-0000-0000000d2561', '1001', 'Leche', 'unit', 900, 1500),
  ('00000000-0000-0000-0000-0000000d2567', '00000000-0000-0000-0000-0000000d2561', '1002', 'Yerba', 'unit', 3000, 5000),
  ('00000000-0000-0000-0000-0000000d2568', '00000000-0000-0000-0000-0000000d2561', '1003', 'Azúcar', 'unit', 800, 1300);

create temp table t256 (k text primary key, v uuid) on commit drop;
grant all on t256 to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2563', true);
do $$
declare
  v jsonb;
  v_order uuid;
  v_st numeric;
begin
  v := public.save_purchase_order(null, '00000000-0000-0000-0000-0000000d2562', '00000000-0000-0000-0000-0000000d2565', current_date + 2, 'Pedido semanal',
    '[{"product_id":"00000000-0000-0000-0000-0000000d2566","quantity":24,"unit_price":850},{"product_id":"00000000-0000-0000-0000-0000000d2567","quantity":10,"unit_price":2900}]');
  v_order := (v->>'id')::uuid;
  if (v->>'number')::int <> 1 or (select count(*) from purchase_order_items where order_id = v_order) <> 2 then raise exception 'no se armó la orden: %', v; end if;
  -- Se puede cambiar mientras no llegó nada.
  perform public.save_purchase_order(v_order, '00000000-0000-0000-0000-0000000d2562', '00000000-0000-0000-0000-0000000d2565', null, null,
    '[{"product_id":"00000000-0000-0000-0000-0000000d2566","quantity":24,"unit_price":850},{"product_id":"00000000-0000-0000-0000-0000000d2567","quantity":12,"unit_price":2900}]');

  -- Llegan 20 leches, 12 yerbas y 5 azúcares que no estaban: compra con precio pactado / costo, orden parcial.
  v := public.receive_purchase_order(v_order,
    '[{"product_id":"00000000-0000-0000-0000-0000000d2566","quantity":20},{"product_id":"00000000-0000-0000-0000-0000000d2567","quantity":12},{"product_id":"00000000-0000-0000-0000-0000000d2568","quantity":5}]',
    current_date, 'A-0001-00001234', false);
  if v->>'status' <> 'parcial' then raise exception 'debía quedar parcial: %', v; end if;
  if (select total from purchases where id = (v->>'purchase_id')::uuid) <> 20 * 850 + 12 * 2900 + 5 * 800 then raise exception 'el total de la compra no da'; end if;
  select coalesce(sum(quantity), 0) into v_st from inventory_movements where product_id = '00000000-0000-0000-0000-0000000d2566';
  if v_st <> 20 then raise exception 'el stock de leche no subió 20 (%)', v_st; end if;
  if (select received_qty from purchase_order_items where order_id = v_order and product_id = '00000000-0000-0000-0000-0000000d2568') <> 5 then
    raise exception 'no sumó el producto que no estaba en la orden';
  end if;
  -- Ya no se cambia.
  begin
    perform public.save_purchase_order(v_order, '00000000-0000-0000-0000-0000000d2562', '00000000-0000-0000-0000-0000000d2565', null, null,
      '[{"product_id":"00000000-0000-0000-0000-0000000d2566","quantity":1,"unit_price":1}]');
    raise exception 'cambió una orden con mercadería recibida';
  exception when raise_exception then if sqlerrm = 'cambió una orden con mercadería recibida' then raise; end if;
  end;
  -- Llegan las 4 que faltaban: recibida.
  v := public.receive_purchase_order(v_order, '[{"product_id":"00000000-0000-0000-0000-0000000d2566","quantity":4}]', current_date, null, false);
  if v->>'status' <> 'recibida' or (select count(*) from purchase_order_receipts where order_id = v_order) <> 2 then raise exception 'debía quedar recibida: %', v; end if;
  begin
    perform public.receive_purchase_order(v_order, '[{"product_id":"00000000-0000-0000-0000-0000000d2566","quantity":1}]', current_date, null, false);
    raise exception 'recibió en una orden cerrada';
  exception when raise_exception then if sqlerrm = 'recibió en una orden cerrada' then raise; end if;
  end;

  -- Otra orden, anulada.
  v := public.save_purchase_order(null, '00000000-0000-0000-0000-0000000d2562', '00000000-0000-0000-0000-0000000d2565', null, null,
    '[{"product_id":"00000000-0000-0000-0000-0000000d2568","quantity":10,"unit_price":800}]');
  perform public.void_purchase_order((v->>'id')::uuid, 'Se pidió por teléfono');
  if (select status from purchase_orders where id = (v->>'id')::uuid) <> 'anulada' then raise exception 'no se anuló'; end if;

  -- Inventario con lector: leche contada 22 (había 24), yerba 12 (igual).
  v := public.adjust_stock_counts('00000000-0000-0000-0000-0000000d2562',
    '[{"product_id":"00000000-0000-0000-0000-0000000d2566","counted":22},{"product_id":"00000000-0000-0000-0000-0000000d2567","counted":12}]', 'Inventario mensual');
  if (v->>'changed')::int <> 1 then raise exception 'inventario: %', v; end if;
  select coalesce(sum(quantity), 0) into v_st from inventory_movements where product_id = '00000000-0000-0000-0000-0000000d2566';
  if v_st <> 22 then raise exception 'el stock de leche no quedó en 22 (%)', v_st; end if;
end $$;

-- La cajera ve las órdenes pero no las arma ni ajusta stock.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2564', true);
do $$
begin
  if (select count(*) from purchase_orders) <> 2 then raise exception 'la cajera no ve las órdenes'; end if;
  begin
    perform public.save_purchase_order(null, '00000000-0000-0000-0000-0000000d2562', '00000000-0000-0000-0000-0000000d2565', null, null,
      '[{"product_id":"00000000-0000-0000-0000-0000000d2568","quantity":1,"unit_price":1}]');
    raise exception 'la cajera armó una orden';
  exception when raise_exception then if sqlerrm = 'la cajera armó una orden' then raise; end if;
  end;
  begin
    perform public.adjust_stock_counts('00000000-0000-0000-0000-0000000d2562', '[{"product_id":"00000000-0000-0000-0000-0000000d2568","counted":1}]', 'x');
    raise exception 'la cajera ajustó stock';
  exception when raise_exception then if sqlerrm = 'la cajera ajustó stock' then raise; end if;
  end;
end $$;

reset role;
select 'ok 256_super_ordenes_compra';
rollback;
