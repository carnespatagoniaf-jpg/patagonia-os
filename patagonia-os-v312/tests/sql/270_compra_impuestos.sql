-- Pruebas de la migración 270 (impuestos de la factura en la compra). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan) values
  ('00000000-0000-0000-0000-0000000e2701', 'Carnicería 270', 92701, 'full');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000e2702', '00000000-0000-0000-0000-0000000e2701', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000e2703', 'duenio@c270'),
  ('00000000-0000-0000-0000-0000000e2709', 'cajera@c270');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2703', '00000000-0000-0000-0000-0000000e2701', '00000000-0000-0000-0000-0000000e2702', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000e2709', '00000000-0000-0000-0000-0000000e2701', '00000000-0000-0000-0000-0000000e2702', 'Cajera', 'cashier');
insert into suppliers (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e2704', '00000000-0000-0000-0000-0000000e2701', 'Almacén');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000e2705', '00000000-0000-0000-0000-0000000e2701', '1', 'Maní', 'unit', 0, 2000);

create temp table t270 (k text primary key, v uuid) on commit drop;
grant all on t270 to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2703', true);

do $$
declare
  v_r jsonb;
  v_p uuid;
  v_item uuid;
  v_bal numeric;
begin
  -- 10 maníes a $1.000 neto + $2.600 de IVA y percepciones.
  v_r := public.create_purchase_with_taxes('00000000-0000-0000-0000-0000000e2702', '00000000-0000-0000-0000-0000000e2704', current_date, '0009-1',
    '[{"product_id":"00000000-0000-0000-0000-0000000e2705","quantity":10,"unit":"unit","unit_price":1000}]', 2600);
  v_p := (v_r->>'id')::uuid;
  if (v_r->>'total')::numeric <> 12600 then raise exception 'el total devuelto es %', v_r->>'total'; end if;
  if (select total from purchases where id = v_p) <> 12600 then raise exception 'la compra no quedó en 12.600'; end if;
  if (select tax_amount from purchases where id = v_p) <> 2600 then raise exception 'no guardó los impuestos'; end if;
  -- El costo y el stock salen del neto.
  if (select sum(line_total) from purchase_items where purchase_id = v_p) <> 10000 then raise exception 'los renglones cambiaron'; end if;
  if (select sum(quantity) from inventory_movements where product_id = '00000000-0000-0000-0000-0000000e2705') <> 10 then raise exception 'el stock no es 10'; end if;
  -- La deuda con el proveedor es la factura completa.
  select balance into v_bal from supplier_balance where supplier_id = '00000000-0000-0000-0000-0000000e2704';
  if v_bal <> 12600 then raise exception 'la deuda es %', v_bal; end if;

  -- Editar un renglón no pierde los impuestos: 8 a 1.000 = 8.000 + 2.600.
  select id into v_item from purchase_items where purchase_id = v_p;
  perform public.update_purchase_item(v_item, 8, 1000);
  if (select total from purchases where id = v_p) <> 10600 then raise exception 'al editar quedó %', (select total from purchases where id = v_p); end if;

  -- Corregir los impuestos de una compra ya cargada.
  perform public.set_purchase_taxes(v_p, 1680);
  if (select total from purchases where id = v_p) <> 9680 then raise exception 'la corrección dejó %', (select total from purchases where id = v_p); end if;
  if not exists (select 1 from audit_log where entity_id::text = v_p::text and action = 'purchase.taxes') then raise exception 'no quedó en auditoría'; end if;
  perform public.set_purchase_taxes(v_p, 0);
  if (select total from purchases where id = v_p) <> 8000 then raise exception 'sacar los impuestos dejó %', (select total from purchases where id = v_p); end if;

  -- Un cero de más no infla la deuda.
  begin
    perform public.set_purchase_taxes(v_p, 80000);
    raise exception 'aceptó impuestos mayores que lo comprado';
  exception when others then
    if sqlerrm not like 'Los impuestos%' then raise; end if;
  end;
  begin
    perform public.set_purchase_taxes(v_p, -5);
    raise exception 'aceptó impuestos negativos';
  exception when others then
    if sqlerrm not like 'Los impuestos%' then raise; end if;
  end;

  -- Sin impuestos funciona igual que siempre.
  v_r := public.create_purchase_with_taxes('00000000-0000-0000-0000-0000000e2702', '00000000-0000-0000-0000-0000000e2704', current_date, null,
    '[{"product_id":"00000000-0000-0000-0000-0000000e2705","quantity":1,"unit":"unit","unit_price":500}]', 0);
  if (v_r->>'total')::numeric <> 500 then raise exception 'sin impuestos dio %', v_r->>'total'; end if;

  insert into t270 values ('compra', v_p);
end
$$;

-- Una cajera no puede tocar los impuestos.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2709', true);
do $$
begin
  perform public.set_purchase_taxes((select v from t270 where k = 'compra'), 100);
  raise exception 'la cajera pudo cambiar los impuestos';
exception when others then
  if sqlerrm like 'la cajera%' then raise; end if;
end
$$;

-- Otra empresa no ve la compra.
reset role;
insert into companies (id, name, client_number, plan) values ('00000000-0000-0000-0000-0000000e2711', 'Otra 270', 92711, 'full');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000e2712', '00000000-0000-0000-0000-0000000e2711', 'X');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000e2713', 'otro@c270');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2713', '00000000-0000-0000-0000-0000000e2711', '00000000-0000-0000-0000-0000000e2712', 'Otro', 'owner');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2713', true);
do $$
begin
  perform public.set_purchase_taxes((select v from t270 where k = 'compra'), 100);
  raise exception 'otra empresa pudo cambiar los impuestos';
exception when others then
  if sqlerrm not like 'Compra inválida%' then raise; end if;
end
$$;

select 'ok 270' as resultado;
rollback;
