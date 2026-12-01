-- Pruebas de la migración 254 (los reportes restan las devoluciones). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2541', 'Súper 254', 92541, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2542', '00000000-0000-0000-0000-0000000d2541', 'Sucursal 1');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2543', 'duenio@super254');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2543', '00000000-0000-0000-0000-0000000d2541', '00000000-0000-0000-0000-0000000d2542', 'Dueño', 'owner');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2544', '00000000-0000-0000-0000-0000000d2541', 'Efectivo', 'cash');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2545', '00000000-0000-0000-0000-0000000d2541', '1001', 'Leche', 'unit', 900, 1500);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2543', true);

do $$
declare
  v_shift uuid;
  v_sale uuid;
  v_item uuid;
  v_r record;
  v_p jsonb;
  v_today date := public.today_ar();
begin
  v_shift := (public.open_pos_shift('00000000-0000-0000-0000-0000000d2542', 0)->>'id')::uuid;
  perform public.create_pos_sale('00000000-0000-0000-0000-0000000d2542',
    '[{"product_id":"00000000-0000-0000-0000-0000000d2545","quantity":4}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2544","amount":6000}]', v_shift, 0, 0, gen_random_uuid());
  select id into v_sale from pos_sales where pos_shift_id = v_shift;
  select id into v_item from pos_sale_items where sale_id = v_sale;
  perform public.pos_sale_return(v_sale, jsonb_build_array(jsonb_build_object('item_id', v_item, 'quantity', 1)), 'Vencida', v_shift, null, null, null);

  -- Ranking: 3 leches, $4.500, costo 2.700.
  select * into v_r from public.sales_by_product('00000000-0000-0000-0000-0000000d2542', now() - interval '1 day', now() + interval '1 day');
  if v_r.quantity <> 3 or v_r.amount <> 4500 or v_r.cost <> 2700 or v_r.lines <> 1 then
    raise exception 'ranking: % % % %', v_r.quantity, v_r.amount, v_r.cost, v_r.lines;
  end if;

  -- Ventas por día y cuenta: 6.000 − 1.500.
  if (select sum(amount) from public.pos_sales_by_day_account('00000000-0000-0000-0000-0000000d2542', v_today, v_today)) <> 4500 then
    raise exception 'por día y cuenta no restó la devolución';
  end if;

  -- Resultado: Mostrador 4.500 con la devolución aparte, líneas 4.500 al costo 2.700.
  v_p := public.period_result_report('00000000-0000-0000-0000-0000000d2542', v_today, v_today);
  if (v_p->'sales'->>'mostrador_total')::numeric <> 4500 or (v_p->'sales'->>'returns_total')::numeric <> 1500
     or (v_p->'sales'->>'returns_count')::int <> 1
     or (v_p->'sales'->'lines'->>'identified_amount')::numeric <> 4500 or (v_p->'sales'->'lines'->>'identified_cost')::numeric <> 2700
     or (v_p->'sales'->'lines'->>'missing_cost_amount')::numeric <> 0 then
    raise exception 'resultado: %', v_p->'sales';
  end if;

  -- Hoy: 4.500.
  if (select sales_total from public.owner_today() where branch_id = '00000000-0000-0000-0000-0000000d2542') <> 4500 then
    raise exception 'Inicio del dueño no restó la devolución';
  end if;
end $$;

reset role;
do $$
begin
  if position('pos_sale_returns' in pg_get_functiondef('public.close_profitability_period(uuid,date,date,numeric,numeric)'::regprocedure)) = 0 then
    raise exception 'el cierre de rentabilidad no resta las devoluciones';
  end if;
end $$;

select 'ok 254_reportes_restan_devoluciones';
rollback;
