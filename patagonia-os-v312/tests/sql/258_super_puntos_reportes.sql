-- Pruebas de la migración 258 (reportes de cadena y puntos). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2581', 'Súper 258', 92581, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2582', '00000000-0000-0000-0000-0000000d2581', 'Centro'),
  ('00000000-0000-0000-0000-0000000d2583', '00000000-0000-0000-0000-0000000d2581', 'Norte');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2584', 'duenio@super258'),
  ('00000000-0000-0000-0000-0000000d258a', 'cajera@super258');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2584', '00000000-0000-0000-0000-0000000d2581', '00000000-0000-0000-0000-0000000d2582', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d258a', '00000000-0000-0000-0000-0000000d2581', '00000000-0000-0000-0000-0000000d2582', 'Cajera', 'cashier');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2585', '00000000-0000-0000-0000-0000000d2581', 'Efectivo', 'cash');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2586', '00000000-0000-0000-0000-0000000d2581', '1001', 'Leche', 'unit', 900, 1500),
  ('00000000-0000-0000-0000-0000000d2587', '00000000-0000-0000-0000-0000000d2581', '1002', 'Yerba', 'unit', 3000, 5000),
  ('00000000-0000-0000-0000-0000000d2588', '00000000-0000-0000-0000-0000000d2581', '1003', 'Aceite quieto', 'unit', 2000, 3500);
insert into customers (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-0000000d2589', '00000000-0000-0000-0000-0000000d2581', '00000000-0000-0000-0000-0000000d2582', 'Marta');
-- Stock: 20 leches en el Centro, 10 aceites sin vender en el Norte.
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2581', '00000000-0000-0000-0000-0000000d2582', '00000000-0000-0000-0000-0000000d2586', 'adjustment', 20, 'Inicial'),
  ('00000000-0000-0000-0000-0000000d2581', '00000000-0000-0000-0000-0000000d2583', '00000000-0000-0000-0000-0000000d2588', 'adjustment', 10, 'Inicial');

create temp table t258 (k text primary key, v uuid) on commit drop;
grant all on t258 to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2584', true);

do $$
declare
  v_s uuid;
  v_r jsonb;
  v_sale uuid;
  v_b jsonb;
  v_p jsonb;
begin
  v_s := (public.open_pos_shift('00000000-0000-0000-0000-0000000d2582', 0, null, null)->>'id')::uuid;
  -- Venta 1: 4 leches = 6.000 (costo 3.600).
  v_r := public.create_pos_sale('00000000-0000-0000-0000-0000000d2582',
    '[{"product_id":"00000000-0000-0000-0000-0000000d2586","quantity":4}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2585","amount":6000}]', v_s, 0, 0, gen_random_uuid());
  select id into v_sale from pos_sales where pos_shift_id = v_s order by created_at desc limit 1;
  insert into t258 values ('s', v_s), ('sale1', v_sale);

  -- Reporte de hoy: Centro vendió 6.000 en 1 ticket con 2.400 de margen; Norte nada.
  v_r := public.chain_report(public.today_ar(), public.today_ar());
  select x into v_b from jsonb_array_elements(v_r->'branches') x where x->>'name' = 'Centro';
  if (v_b->>'sales')::numeric <> 6000 or (v_b->>'tickets')::int <> 1 or (v_b->>'margin')::numeric <> 2400 then raise exception 'sucursal mal: %', v_b; end if;
  select x into v_b from jsonb_array_elements(v_r->'branches') x where x->>'name' = 'Norte';
  if (v_b->>'sales')::numeric <> 0 then raise exception 'Norte vendió %', v_b; end if;
  -- Leche: vendidas 4 en 1 día, quedan 16 → 4 días de stock.
  select x into v_p from jsonb_array_elements(v_r->'products') x where x->>'code' = '1001';
  if (v_p->>'sold')::numeric <> 4 or (v_p->>'stock')::numeric <> 16 or (v_p->>'days_of_stock')::numeric <> 4 then raise exception 'leche mal: %', v_p; end if;
  -- Aceite: 10 sin vender, 20.000 al costo.
  select x into v_p from jsonb_array_elements(v_r->'stale') x where x->>'code' = '1003';
  if v_p is null or (v_p->>'value')::numeric <> 20000 then raise exception 'aceite quieto mal: %', v_r->'stale'; end if;
  if exists (select 1 from jsonb_array_elements(v_r->'stale') x where x->>'code' = '1001') then raise exception 'la leche no está quieta'; end if;

  -- Puntos apagados: no suma.
  begin
    perform public.loyalty_apply(v_sale, '00000000-0000-0000-0000-0000000d2589', 0);
    raise exception 'sumó con el programa apagado';
  exception when raise_exception then if sqlerrm = 'sumó con el programa apagado' then raise; end if;
  end;

  -- $1.000 = 1 punto, el punto vale $10, se canjea desde 5.
  perform public.save_loyalty_settings(true, 1000, 10, 5);
  v_r := public.loyalty_apply(v_sale, '00000000-0000-0000-0000-0000000d2589', 0);
  if (v_r->>'earned')::int <> 6 or (v_r->>'balance')::int <> 6 then raise exception 'sumar dio %', v_r; end if;
  -- Reintento: no duplica.
  v_r := public.loyalty_apply(v_sale, '00000000-0000-0000-0000-0000000d2589', 0);
  if not (v_r->>'repeated')::boolean or (v_r->>'balance')::int <> 6 then raise exception 'el reintento duplicó: %', v_r; end if;
end $$;

-- La cajera canjea en la caja.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d258a', true);
do $$
declare
  v_r jsonb;
  v_sale uuid;
begin
  -- Venta 2: 2 yerbas = 10.000 menos 60 de 6 puntos canjeados = 9.940 → suma 9 puntos.
  perform public.create_pos_sale('00000000-0000-0000-0000-0000000d2582',
    '[{"product_id":"00000000-0000-0000-0000-0000000d2587","quantity":2}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2585","amount":9940}]', (select v from t258 where k = 's'), 60, 0, gen_random_uuid());
  select id into v_sale from pos_sales where pos_shift_id = (select v from t258 where k = 's') and id <> (select v from t258 where k = 'sale1');
  -- Canjear más de lo que tiene: no.
  begin
    perform public.loyalty_apply(v_sale, '00000000-0000-0000-0000-0000000d2589', 7);
    raise exception 'canjeó de más';
  exception when raise_exception then if sqlerrm = 'canjeó de más' then raise; end if;
  end;
  v_r := public.loyalty_apply(v_sale, '00000000-0000-0000-0000-0000000d2589', 6);
  if (v_r->>'redeemed')::int <> 6 or (v_r->>'earned')::int <> 9 or (v_r->>'balance')::int <> 9 then raise exception 'canjear dio %', v_r; end if;

  -- La cajera no ve el reporte ni cambia la configuración.
  begin
    perform public.chain_report(public.today_ar(), public.today_ar());
    raise exception 'la cajera vio el reporte';
  exception when raise_exception then if sqlerrm = 'la cajera vio el reporte' then raise; end if;
  end;
  begin
    perform public.save_loyalty_settings(false, 1000, 10, 5);
    raise exception 'la cajera cambió los puntos';
  exception when raise_exception then if sqlerrm = 'la cajera cambió los puntos' then raise; end if;
  end;
end $$;

-- Un canje sin el descuento en la venta: no.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2584', true);
do $$
declare
  v_sale uuid;
begin
  perform public.create_pos_sale('00000000-0000-0000-0000-0000000d2582',
    '[{"product_id":"00000000-0000-0000-0000-0000000d2586","quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2585","amount":1500}]', (select v from t258 where k = 's'), 0, 0, gen_random_uuid());
  select ps.id into v_sale from pos_sales ps where ps.pos_shift_id = (select v from t258 where k = 's')
    and not exists (select 1 from loyalty_moves m where m.sale_id = ps.id);
  begin
    perform public.loyalty_apply(v_sale, '00000000-0000-0000-0000-0000000d2589', 5);
    raise exception 'canjeó sin descuento';
  exception when raise_exception then if sqlerrm = 'canjeó sin descuento' then raise; end if;
  end;
end $$;

reset role;
select 'ok 258_super_puntos_reportes';
rollback;
