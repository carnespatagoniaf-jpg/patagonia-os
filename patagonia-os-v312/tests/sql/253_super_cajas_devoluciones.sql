-- Pruebas de la migración 253 (varias cajas por sucursal y devoluciones parciales). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2531', 'Súper 253', 92531, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2532', '00000000-0000-0000-0000-0000000d2531', 'Sucursal 1'),
  ('00000000-0000-0000-0000-0000000d2533', '00000000-0000-0000-0000-0000000d2531', 'Sucursal 2');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2534', 'duenio@super253');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2534', '00000000-0000-0000-0000-0000000d2531', '00000000-0000-0000-0000-0000000d2532', 'Dueño', 'owner');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2535', '00000000-0000-0000-0000-0000000d2531', 'Efectivo', 'cash');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2536', '00000000-0000-0000-0000-0000000d2531', '1001', 'Leche', 'unit', 900, 1500),
  ('00000000-0000-0000-0000-0000000d2537', '00000000-0000-0000-0000-0000000d2531', '1002', 'Yerba', 'unit', 3000, 5000);

create temp table t253 (k text primary key, v uuid) on commit drop;
grant all on t253 to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2534', true);

do $$
declare
  v_r jsonb;
  v_s1 uuid;
  v_s2 uuid;
  v_sale uuid;
begin
  -- Dos cajas abiertas a la vez en la misma sucursal; la misma caja dos veces devuelve el mismo turno.
  v_s1 := (public.open_pos_shift('00000000-0000-0000-0000-0000000d2532', 1000, null, null, null, 1)->>'id')::uuid;
  v_s2 := (public.open_pos_shift('00000000-0000-0000-0000-0000000d2532', 0, null, null, null, 2)->>'id')::uuid;
  if v_s1 = v_s2 then raise exception 'la caja 2 usó el turno de la caja 1'; end if;
  v_r := public.open_pos_shift('00000000-0000-0000-0000-0000000d2532', 0, null, null, null, 2);
  if (v_r->>'id')::uuid <> v_s2 or not (v_r->>'already_open')::boolean then raise exception 'abrió dos turnos en la caja 2'; end if;
  -- Sin número: la caja 1 (como siempre).
  if (public.open_pos_shift('00000000-0000-0000-0000-0000000d2532', 0, null, null)->>'id')::uuid <> v_s1 then raise exception 'sin número no fue a la caja 1'; end if;
  if (select register_no from pos_shifts where id = v_s2) <> 2 then raise exception 'no guardó el número de caja'; end if;

  -- Venta en la caja 1: 4 leches (6.000) + 1 yerba (5.000) con $1.100 de descuento del ticket = 9.900.
  v_r := public.create_pos_sale('00000000-0000-0000-0000-0000000d2532',
    '[{"product_id":"00000000-0000-0000-0000-0000000d2536","quantity":4},{"product_id":"00000000-0000-0000-0000-0000000d2537","quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2535","amount":9900}]', v_s1, 1100, 0, gen_random_uuid());
  v_sale := (v_r->>'id')::uuid;
  if v_sale is null then v_sale := (v_r->>'sale_id')::uuid; end if;
  if v_sale is null then select id into v_sale from pos_sales where pos_shift_id = v_s1; end if;
  insert into t253 values ('sale', v_sale), ('s1', v_s1), ('s2', v_s2);
end $$;

-- Factura B autorizada de la venta (como si ARCA ya la hubiera aprobado): 9.900 = 8.181,82 + 1.718,18.
reset role;
insert into invoices (company_id, branch_id, pos_sale_id, kind, letter, voucher_type, point_of_sale, number, status,
  customer_doc_type, customer_tax_condition, total, net, vat, vat_rate, vat_breakdown)
values ('00000000-0000-0000-0000-0000000d2531', '00000000-0000-0000-0000-0000000d2532', (select v from t253 where k = 'sale'),
  'factura', 'B', 6, 3, 15, 'autorizada', 99, 'consumidor_final', 9900, 8181.82, 1718.18, 21,
  '[{"rate": 21, "net": 8181.82, "vat": 1718.18}]');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2534', true);
do $$
declare
  v_r jsonb;
  v_leche uuid;
  v_yerba uuid;
  v_nc record;
  v_key uuid := gen_random_uuid();
begin
  select id into v_leche from pos_sale_items where sale_id = (select v from t253 where k = 'sale') and product_id = '00000000-0000-0000-0000-0000000d2536';
  select id into v_yerba from pos_sale_items where sale_id = (select v from t253 where k = 'sale') and product_id = '00000000-0000-0000-0000-0000000d2537';

  -- Devolver 2 leches desde la caja 2: 3.000 × 0,9 (descuento del ticket) = 2.700.
  v_r := public.pos_sale_return((select v from t253 where k = 'sale'), jsonb_build_array(jsonb_build_object('item_id', v_leche, 'quantity', 2)),
    'Vencida', (select v from t253 where k = 's2'), null, null, v_key);
  if not (v_r->>'ok')::boolean or (v_r->>'total')::numeric <> 2700 then raise exception 'la devolución dio %', v_r; end if;
  -- Reintento con la misma clave: la misma devolución.
  if (public.pos_sale_return((select v from t253 where k = 'sale'), jsonb_build_array(jsonb_build_object('item_id', v_leche, 'quantity', 2)),
      'Vencida', (select v from t253 where k = 's2'), null, null, v_key)->>'id') <> (v_r->>'id') then
    raise exception 'el reintento duplicó la devolución';
  end if;

  -- La plata sale de la caja 2, el stock vuelve y hay nota de crédito por 2.700.
  if (select amount from treasury_movements where movement_type = 'devolucion' and pos_shift_id = (select v from t253 where k = 's2')) <> 2700 then
    raise exception 'la plata no salió de la caja 2';
  end if;
  if (select sum(quantity) from inventory_movements where movement_type = 'sale_return') <> 2 then raise exception 'el stock no volvió'; end if;
  select * into v_nc from invoices where kind = 'nota_credito';
  if v_nc.total <> 2700 or v_nc.voucher_type <> 8 or v_nc.status <> 'pendiente' or v_nc.net + v_nc.vat <> 2700
     or (v_nc.vat_breakdown->0->>'net')::numeric <> v_nc.net then
    raise exception 'nota de crédito mal: total % net % vat % %', v_nc.total, v_nc.net, v_nc.vat, v_nc.vat_breakdown;
  end if;

  -- No se puede devolver más de lo vendido.
  begin
    perform public.pos_sale_return((select v from t253 where k = 'sale'), jsonb_build_array(jsonb_build_object('item_id', v_leche, 'quantity', 3)),
      'Otra', (select v from t253 where k = 's1'), null, null, null);
    raise exception 'devolvió más de lo vendido';
  exception when raise_exception then if sqlerrm = 'devolvió más de lo vendido' then raise; end if;
  end;

  -- El resto (2 leches + la yerba) desde la caja 1: 2.700 + 4.500 = 7.200; dos notas de crédito suman la factura.
  v_r := public.pos_sale_return((select v from t253 where k = 'sale'), jsonb_build_array(
    jsonb_build_object('item_id', v_leche, 'quantity', 2), jsonb_build_object('item_id', v_yerba, 'quantity', 1)),
    'Se arrepintió', (select v from t253 where k = 's1'), null, null, null);
  if (v_r->>'total')::numeric <> 7200 then raise exception 'el resto dio %', v_r; end if;
  if (select sum(total) from invoices where kind = 'nota_credito') <> 9900 then raise exception 'las notas de crédito no suman la factura'; end if;

  -- Desde otra sucursal no.
  perform public.open_pos_shift('00000000-0000-0000-0000-0000000d2533', 0, null, null, null, 1);
  begin
    perform public.pos_sale_return((select v from t253 where k = 'sale'), jsonb_build_array(jsonb_build_object('item_id', v_yerba, 'quantity', 1)),
      'x', (select id from pos_shifts where branch_id = '00000000-0000-0000-0000-0000000d2533' and status = 'open'), null, null, null);
    raise exception 'devolvió desde otra sucursal';
  exception when raise_exception then if sqlerrm = 'devolvió desde otra sucursal' then raise; end if;
  end;

  -- Una venta con devoluciones no se anula entera.
  begin
    perform public.void_pos_sale((select v from t253 where k = 'sale'), 'Error', null);
    raise exception 'anuló una venta con devoluciones';
  exception when raise_exception then if sqlerrm = 'anuló una venta con devoluciones' then raise; end if;
  end;
end $$;

reset role;
select 'ok 253_super_cajas_devoluciones';
rollback;
