-- Pruebas de la migración 260 (puntos en devoluciones y anulaciones, ajuste a mano, promociones por venta). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2601', 'Súper 260', 92601, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2602', '00000000-0000-0000-0000-0000000d2601', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2603', 'duenio@super260'),
  ('00000000-0000-0000-0000-0000000d2609', 'cajera@super260');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2603', '00000000-0000-0000-0000-0000000d2601', '00000000-0000-0000-0000-0000000d2602', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2609', '00000000-0000-0000-0000-0000000d2601', '00000000-0000-0000-0000-0000000d2602', 'Cajera', 'cashier');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2604', '00000000-0000-0000-0000-0000000d2601', 'Efectivo', 'cash');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2605', '00000000-0000-0000-0000-0000000d2601', '1001', 'Yerba', 'unit', 3000, 5000);
insert into customers (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-0000000d2606', '00000000-0000-0000-0000-0000000d2601', '00000000-0000-0000-0000-0000000d2602', 'Marta');
insert into promotions (id, company_id, name, kind, pct) values
  ('00000000-0000-0000-0000-0000000d2607', '00000000-0000-0000-0000-0000000d2601', '10% yerba', 'pct', 10);
insert into loyalty_settings (company_id, active, pesos_per_point, point_value, min_redeem) values
  ('00000000-0000-0000-0000-0000000d2601', true, 1000, 10, 1);

create temp table t260 (k text primary key, v uuid) on commit drop;
grant all on t260 to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2603', true);

do $$
declare
  v_s uuid;
  v_sale uuid;
  v_sale2 uuid;
  v_item uuid;
  v_c constant uuid := '00000000-0000-0000-0000-0000000d2606';
begin
  v_s := (public.open_pos_shift('00000000-0000-0000-0000-0000000d2602', 0, null, null)->>'id')::uuid;
  -- Venta 1: 4 yerbas = 20.000 → 20 puntos.
  perform public.create_pos_sale('00000000-0000-0000-0000-0000000d2602', '[{"product_id":"00000000-0000-0000-0000-0000000d2605","quantity":4}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2604","amount":20000}]', v_s, 0, 0, gen_random_uuid());
  select id into v_sale from pos_sales where pos_shift_id = v_s;
  perform public.loyalty_apply(v_sale, v_c, 0);
  if public.loyalty_balance(v_c) <> 20 then raise exception 'no sumó 20'; end if;

  -- Devuelve 1 de 4 (5.000): quedan 15.000 de 20.000 → 15 puntos.
  select id into v_item from pos_sale_items where sale_id = v_sale;
  perform public.pos_sale_return(v_sale, jsonb_build_array(jsonb_build_object('item_id', v_item, 'quantity', 1)), 'Rota', v_s, null, null, gen_random_uuid());
  if public.loyalty_balance(v_c) <> 15 then raise exception 'la devolución dejó % puntos', public.loyalty_balance(v_c); end if;
  -- Otra devolución de 1: quedan 10.000 → 10 puntos.
  perform public.pos_sale_return(v_sale, jsonb_build_array(jsonb_build_object('item_id', v_item, 'quantity', 1)), 'Rota', v_s, null, null, gen_random_uuid());
  if public.loyalty_balance(v_c) <> 10 then raise exception 'la segunda devolución dejó %', public.loyalty_balance(v_c); end if;

  -- Venta 2: 2 yerbas = 10.000 menos 50 de 5 puntos canjeados = 9.950 → suma 9. Saldo 10 - 5 + 9 = 14.
  perform public.create_pos_sale('00000000-0000-0000-0000-0000000d2602', '[{"product_id":"00000000-0000-0000-0000-0000000d2605","quantity":2}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2604","amount":9950}]', v_s, 50, 0, gen_random_uuid());
  select id into v_sale2 from pos_sales where pos_shift_id = v_s and id <> v_sale;
  perform public.loyalty_apply(v_sale2, v_c, 5);
  if public.loyalty_balance(v_c) <> 14 then raise exception 'el canje dejó %', public.loyalty_balance(v_c); end if;

  -- Promociones de la venta 2: una vez; el reintento no duplica.
  if public.record_sale_promotions(v_sale2, '[{"promotion_id":"00000000-0000-0000-0000-0000000d2607","amount":1000}]') <> 1 then raise exception 'no guardó la promo'; end if;
  if public.record_sale_promotions(v_sale2, '[{"promotion_id":"00000000-0000-0000-0000-0000000d2607","amount":1000}]') <> 0 then raise exception 'duplicó la promo'; end if;
  if (select discount from public.promotions_report(public.today_ar(), public.today_ar())) <> 1000 then raise exception 'el reporte de promos no da 1000'; end if;

  -- Anular la venta 2: vuelve lo canjeado (5) y sale lo sumado (9) → 10.
  perform public.void_pos_sale(v_sale2, 'Error de caja', null);
  if public.loyalty_balance(v_c) <> 10 then raise exception 'la anulación dejó %', public.loyalty_balance(v_c); end if;
  -- La venta anulada no cuenta en el reporte de promociones.
  if exists (select 1 from public.promotions_report(public.today_ar(), public.today_ar())) then raise exception 'cuenta la venta anulada'; end if;

  -- Ajuste a mano: +5 con motivo; no puede dejar el saldo negativo.
  if (public.loyalty_adjust(v_c, 5, 'Compra del sábado sin tarjeta')->>'balance')::int <> 15 then raise exception 'el ajuste no sumó'; end if;
  begin
    perform public.loyalty_adjust(v_c, -16, 'Error');
    raise exception 'dejó el saldo negativo';
  exception when raise_exception then if sqlerrm = 'dejó el saldo negativo' then raise; end if;
  end;
  insert into t260 values ('c', v_c);
end $$;

-- La cajera no ajusta ni ve el reporte de promociones.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2609', true);
do $$
begin
  begin
    perform public.loyalty_adjust((select v from t260 where k = 'c'), 100, 'Regalo');
    raise exception 'la cajera ajustó';
  exception when raise_exception then if sqlerrm = 'la cajera ajustó' then raise; end if;
  end;
  begin
    perform public.promotions_report(public.today_ar(), public.today_ar());
    raise exception 'la cajera vio el reporte';
  exception when raise_exception then if sqlerrm = 'la cajera vio el reporte' then raise; end if;
  end;
end $$;

reset role;
select 'ok 260_super_cierre_piloto';
rollback;
