-- Pruebas de las migraciones 280 y 281: con 'caja_primer_conteo' el primer conteo del cierre de caja no se puede
-- cambiar; sin esa opción sigue como antes. Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-00000000c281', 'Caja 280', 9280, 'full', '{caja_primer_conteo}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000c282', '00000000-0000-0000-0000-00000000c281', 'Centro');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000c283', 'duenio@caja280');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-00000000c283', '00000000-0000-0000-0000-00000000c281', '00000000-0000-0000-0000-00000000c282', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-00000000c284', '00000000-0000-0000-0000-00000000c281', '1', 'Vacío', 'kg', 9000, 15000);
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-00000000c285', '00000000-0000-0000-0000-00000000c281', 'Efectivo', 'cash'),
  ('00000000-0000-0000-0000-00000000c286', '00000000-0000-0000-0000-00000000c281', 'Mercado Pago', 'transfer');

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000c283', true);

do $$
declare
  r jsonb;
  v_shift uuid;
  v_close jsonb;
  v_cash constant uuid := '00000000-0000-0000-0000-00000000c285';
  v_mp constant uuid := '00000000-0000-0000-0000-00000000c286';
  v_br constant uuid := '00000000-0000-0000-0000-00000000c282';
  v_p constant uuid := '00000000-0000-0000-0000-00000000c284';
begin
  -- Abre con $10.000 y vende $15.000 en efectivo + $7.500 por Mercado Pago: tendría que haber $25.000 en el cajón.
  r := public.open_pos_shift(v_br, 10000);
  v_shift := (r ->> 'id')::uuid;
  r := public.create_pos_sale(v_br, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1)),
    jsonb_build_array(jsonb_build_object('account_id', v_cash, 'amount', 15000)), v_shift, 0, 0, gen_random_uuid());
  r := public.create_pos_sale(v_br, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 0.5)),
    jsonb_build_array(jsonb_build_object('account_id', v_mp, 'amount', 7500, 'reference', 'op123')), v_shift, 0, 0, gen_random_uuid());

  -- Primer conteo: cuenta $24.000 (falta $1.000).
  r := public.check_pos_shift_count(v_shift, jsonb_build_object('cash', 24000,
    'accounts', jsonb_build_array(jsonb_build_object('account_id', v_mp, 'amount', 7500))));
  if (r ->> 'cash_difference')::numeric <> -1000 or (r ->> 'locked')::boolean then
    raise exception 'primer conteo: %', r;
  end if;

  -- Vuelve a contar poniendo justo lo que da: el sistema se queda con el primero y lo avisa.
  r := public.check_pos_shift_count(v_shift, jsonb_build_object('cash', 25000,
    'accounts', jsonb_build_array(jsonb_build_object('account_id', v_mp, 'amount', 7500))));
  if not (r ->> 'locked')::boolean or (r ->> 'cash_declared')::numeric <> 24000 or (r ->> 'cash_difference')::numeric <> -1000 then
    raise exception 'el segundo conteo cambió el número: %', r;
  end if;
  if (r ->> 'attempt')::int <> 2 then raise exception 'no guardó el intento: %', r; end if;
  if exists (select 1 from pos_shift_count_checks where pos_shift_id = v_shift and (declared ->> 'cash')::numeric <> 24000) then
    raise exception 'quedó guardado un conteo distinto del primero';
  end if;

  -- Tampoco se puede tocar lo declarado en Mercado Pago.
  r := public.check_pos_shift_count(v_shift, jsonb_build_object('cash', 24000,
    'accounts', jsonb_build_array(jsonb_build_object('account_id', v_mp, 'amount', 9000))));
  if not (r ->> 'locked')::boolean or (r -> 'accounts' -> 0 ->> 'declared')::numeric <> 7500 then
    raise exception 'cambió Mercado Pago: %', r;
  end if;

  -- Recontrolar con lo mismo (después de corregir un medio de pago) no avisa nada.
  r := public.check_pos_shift_count(v_shift, jsonb_build_object('cash', 24000,
    'accounts', jsonb_build_array(jsonb_build_object('account_id', v_mp, 'amount', 7500))));
  if (r ->> 'locked')::boolean then raise exception 'avisó con los mismos números: %', r; end if;

  -- Cierra mandando $25.000: se cierra con los $24.000 del primer conteo y queda el faltante de $1.000.
  v_close := public.close_pos_shift(v_shift, 25000);
  if (v_close ->> 'difference')::numeric <> -1000 or (v_close ->> 'counted_cash')::numeric <> 24000 then
    raise exception 'cierre: %', v_close;
  end if;
  if (select closing_counted_cash from pos_shifts where id = v_shift) <> 24000 then
    raise exception 'el turno guardó otro efectivo contado';
  end if;
  if not exists (select 1 from treasury_movements where account_id = v_cash and movement_type = 'ajuste'
                 and direction = 'out' and amount = 1000 and reference_type = 'pos_shift_close' and reference_id = v_shift) then
    raise exception 'el faltante no quedó anotado';
  end if;

  -- Un turno sin conteo (modo viejo) sigue cerrando con lo que manden.
  r := public.open_pos_shift(v_br, 5000);
  v_shift := (r ->> 'id')::uuid;
  v_close := public.close_pos_shift(v_shift, 5000);
  if (v_close ->> 'difference')::numeric <> 0 or (v_close ->> 'counted_cash')::numeric <> 5000 then
    raise exception 'cierre sin conteo: %', v_close;
  end if;

  -- Una empresa sin la opción: puede volver a contar y cierra con lo último que manda (como antes de la 280).
  update companies set features = '{}' where id = '00000000-0000-0000-0000-00000000c281';
  r := public.open_pos_shift(v_br, 5000);
  v_shift := (r ->> 'id')::uuid;
  r := public.check_pos_shift_count(v_shift, jsonb_build_object('cash', 4000, 'accounts', '[]'::jsonb));
  r := public.check_pos_shift_count(v_shift, jsonb_build_object('cash', 5000, 'accounts', '[]'::jsonb));
  if (r ->> 'locked')::boolean or (r ->> 'cash_declared')::numeric <> 5000 then
    raise exception 'sin la opción se trabó: %', r;
  end if;
  v_close := public.close_pos_shift(v_shift, 5000);
  if (v_close ->> 'counted_cash')::numeric <> 5000 then
    raise exception 'sin la opción no cerró con lo último: %', v_close;
  end if;
end $$;

rollback;
