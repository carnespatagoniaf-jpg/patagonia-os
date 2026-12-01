-- Pruebas de la migración 261 (supervisor, vencimientos y mermas, posnet integrado). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2611', 'Súper 261', 92611, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2612', '00000000-0000-0000-0000-0000000d2611', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2613', 'duenio@super261'),
  ('00000000-0000-0000-0000-0000000d2619', 'cajera@super261');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2613', '00000000-0000-0000-0000-0000000d2611', '00000000-0000-0000-0000-0000000d2612', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2619', '00000000-0000-0000-0000-0000000d2611', '00000000-0000-0000-0000-0000000d2612', 'Cajera', 'cashier');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2614', '00000000-0000-0000-0000-0000000d2611', 'Mercado Pago', 'transfer');
insert into product_categories (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2615', '00000000-0000-0000-0000-0000000d2611', 'Lácteos');
insert into products (id, company_id, code, name, unit, cost, price_retail, category_id) values
  ('00000000-0000-0000-0000-0000000d2616', '00000000-0000-0000-0000-0000000d2611', '1001', 'Yogur', 'unit', 500, 900, '00000000-0000-0000-0000-0000000d2615');
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2611', '00000000-0000-0000-0000-0000000d2612', '00000000-0000-0000-0000-0000000d2616', 'adjustment', 30, 'Inicial');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2613', true);

do $$
declare
  v_r jsonb;
  v_lot uuid;
  v_term uuid;
begin
  -- Sin clave de autorización no se pueden prender los controles.
  begin
    perform public.save_pos_supervisor_rules(null, true, false, null, false);
    raise exception 'prendió sin clave';
  exception when raise_exception then if sqlerrm = 'prendió sin clave' then raise; end if;
  end;
  perform public.set_pos_void_pin(null, '4321');
  -- Con clave cargada, cambiar las reglas la pide.
  if (public.save_pos_supervisor_rules('9999', true, true, 10, true)->>'ok')::boolean then raise exception 'guardó con la clave mala'; end if;
  if exists (select 1 from pos_supervisor_rules where company_id = '00000000-0000-0000-0000-0000000d2611') then raise exception 'quedaron reglas con la clave mala'; end if;
  if not (public.save_pos_supervisor_rules('4321', true, true, 10, true)->>'ok')::boolean then raise exception 'no guardó con la clave buena'; end if;
  if not (select strict_blind_close from pos_supervisor_rules where company_id = '00000000-0000-0000-0000-0000000d2611') then raise exception 'no guardó las reglas'; end if;

  -- Clave del supervisor: bien, mal; queda en la auditoría.
  if not (public.verify_supervisor_pin('4321', 'quitar_producto', '{"producto":"Yogur"}')->>'ok')::boolean then raise exception 'la clave buena no anduvo'; end if;
  if (public.verify_supervisor_pin('0000', 'descuento')->>'ok')::boolean then raise exception 'la clave mala anduvo'; end if;
  if not exists (select 1 from audit_log where action = 'supervisor.quitar_producto' and company_id = '00000000-0000-0000-0000-0000000d2611') then raise exception 'no auditó'; end if;

  -- Vencimientos: dos lotes; uno se decomisa (descuenta 6 del stock y queda la merma de Lácteos).
  perform public.add_product_lots('00000000-0000-0000-0000-0000000d2612', jsonb_build_array(
    jsonb_build_object('product_id', '00000000-0000-0000-0000-0000000d2616', 'expires_on', public.today_ar() + 2, 'quantity', 6, 'lot', 'L1'),
    jsonb_build_object('product_id', '00000000-0000-0000-0000-0000000d2616', 'expires_on', public.today_ar() + 20, 'quantity', 12)));
  select id into v_lot from product_lots where lot = 'L1';
  v_r := public.close_product_lot(v_lot, 'decomisado');
  if (v_r->>'stock_waste_id') is null then raise exception 'no decomisó'; end if;
  if (select sum(quantity) from inventory_movements where product_id = '00000000-0000-0000-0000-0000000d2616') <> 24 then raise exception 'no descontó el stock'; end if;
  if (select cost from public.waste_report(public.today_ar(), public.today_ar()) where category = 'Lácteos' and reason = 'vencido') <> 3000 then raise exception 'la merma no da 3000'; end if;
  begin
    perform public.close_product_lot(v_lot, 'vendido');
    raise exception 'cerró dos veces';
  exception when raise_exception then if sqlerrm = 'cerró dos veces' then raise; end if;
  end;
  -- Fecha absurda: no.
  begin
    perform public.add_product_lots('00000000-0000-0000-0000-0000000d2612', jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0000-0000000d2616', 'expires_on', '2001-01-01', 'quantity', 1)));
    raise exception 'aceptó fecha vieja';
  exception when raise_exception then if sqlerrm = 'aceptó fecha vieja' then raise; end if;
  end;

  -- Posnet: una terminal por caja; otra en la misma caja reemplaza a la anterior.
  v_term := public.save_payment_terminal('00000000-0000-0000-0000-0000000d2612', 1, 'NEWLAND_N950__N950NCB0001', 'Caja 1', '00000000-0000-0000-0000-0000000d2614');
  perform public.save_payment_terminal('00000000-0000-0000-0000-0000000d2612', 1, 'NEWLAND_N950__N950NCB0002', 'Caja 1 nueva', '00000000-0000-0000-0000-0000000d2614');
  if (select count(*) from payment_terminals where active) <> 1 then raise exception 'quedaron dos terminales en la caja 1'; end if;
end $$;

-- La cajera: no cambia reglas, no carga lotes; sí usa la clave del supervisor.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2619', true);
do $$
begin
  begin
    perform public.save_pos_supervisor_rules('4321', false, false, null, false);
    raise exception 'la cajera cambió las reglas';
  exception when raise_exception then if sqlerrm = 'la cajera cambió las reglas' then raise; end if;
  end;
  begin
    perform public.add_product_lots('00000000-0000-0000-0000-0000000d2612', jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0000-0000000d2616', 'expires_on', public.today_ar() + 5, 'quantity', 1)));
    raise exception 'la cajera cargó lotes';
  exception when raise_exception then if sqlerrm = 'la cajera cargó lotes' then raise; end if;
  end;
  if not (public.verify_supervisor_pin('4321', 'cancelar_ticket')->>'ok')::boolean then raise exception 'la cajera no pudo pedir autorización'; end if;
end $$;

reset role;
-- Los intentos fallidos (la regla con clave mala y la verificación con clave mala) cuentan para el bloqueo de 149.
do $$
begin
  if (select count(*) from pos_void_pin_failures where company_id = '00000000-0000-0000-0000-0000000d2611') <> 2 then raise exception 'no contó los intentos fallidos'; end if;
end $$;
select 'ok 261_super_fase2';
rollback;
