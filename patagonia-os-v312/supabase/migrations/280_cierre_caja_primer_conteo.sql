-- 280: el primer conteo del cierre de caja no se puede cambiar. Dueño, 2026-12-03: "en los cierres de caja pueden ir
-- para atrás y emparejar el número, eso está mal, la cajera no puede tener la posibilidad de ir para atrás".
-- Hasta ahora, quien tenía Tesorería (muchas cajeras usan el usuario del dueño) veía la diferencia, tocaba "Volver a
-- contar" y escribía el número que daba justo; y cualquiera podía cancelar, reabrir el cierre y poner otro número.
-- El dueño veía el primer conteo en Control de caja, pero el turno se cerraba con el último.
-- Ahora, en el servidor (no alcanza con esconder el botón):
--   * check_pos_shift_count: si el turno ya tiene un conteo, usa SIEMPRE lo declarado la primera vez, aunque manden
--     otros números (devuelve 'locked' = true para que la pantalla lo avise). Recontrolar con lo mismo sigue andando
--     (después de corregir una venta cobrada con el medio de pago equivocado).
--   * close_pos_shift: si el turno ya tiene un conteo, cierra con el efectivo del primer conteo, no con el que manden.
--     Sin conteo (modo sin servidor, o un cierre viejo) sigue igual.
-- Se redefinen enteras (regla de la auditoría 02/12), copiadas de producción (idéntica a staging) con el cambio.
-- La 281 lo deja solo para las empresas con 'caja_primer_conteo'.

CREATE OR REPLACE FUNCTION public.check_pos_shift_count(p_pos_shift_id uuid, p_declared jsonb, p_employee_id uuid DEFAULT NULL::uuid, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_shift public.pos_shifts%rowtype;
  v_employee uuid;
  v_expected jsonb;
  v_cash_declared numeric(14,2);
  v_cash_expected numeric(14,2);
  v_rows jsonb;
  v_attempt integer;
  v_max numeric(14,2);
  v_first numeric(14,2);
  v_first_declared jsonb;
  v_locked boolean := false;
begin
  if v_user_id is null then raise exception 'Usuario no autenticado'; end if;
  select company_id into v_company_id from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then raise exception 'Perfil inválido'; end if;

  select * into v_shift from public.pos_shifts
  where id = p_pos_shift_id and company_id = v_company_id
  for update;
  if not found then raise exception 'Turno inválido'; end if;
  if v_shift.status <> 'open' then raise exception 'El turno ya está cerrado'; end if;

  if public.pos_cashier_required(v_company_id, v_shift.branch_id) then
    v_employee := public.pos_verify_cashier(v_company_id, v_shift.branch_id, p_employee_id, p_pin);
  end if;

  -- 280: lo primero que se contó no se cambia.
  select c.declared into v_first_declared from public.pos_shift_count_checks c
  where c.pos_shift_id = p_pos_shift_id order by c.attempt limit 1;
  if v_first_declared is not null then
    v_locked := v_first_declared is distinct from p_declared;
    p_declared := v_first_declared;
  end if;

  if p_declared is null or jsonb_typeof(p_declared -> 'cash') is distinct from 'number' then
    raise exception 'Falta el efectivo contado';
  end if;
  v_cash_declared := (p_declared ->> 'cash')::numeric;
  if v_cash_declared < 0 then raise exception 'El efectivo contado no puede ser negativo'; end if;

  v_expected := public.pos_shift_expected(p_pos_shift_id);
  v_cash_expected := (v_expected ->> 'cash_expected')::numeric;

  with declared as (
    select (d ->> 'account_id')::uuid as account_id, (d ->> 'amount')::numeric as amount
    from jsonb_array_elements(coalesce(p_declared -> 'accounts', '[]'::jsonb)) d
    where d ->> 'account_id' is not null and jsonb_typeof(d -> 'amount') = 'number'
  ),
  expected as (
    select (e ->> 'account_id')::uuid as account_id, (e ->> 'expected')::numeric as amount,
           (e ->> 'sales_count')::integer as sales_count
    from jsonb_array_elements(v_expected -> 'accounts') e
  ),
  ids as (
    select account_id from declared union select account_id from expected
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'account_id', ta.id, 'name', ta.name, 'payment_method', ta.payment_method,
           'declared', d.amount, 'expected', coalesce(e.amount, 0),
           'difference', case when d.amount is null then null else d.amount - coalesce(e.amount, 0) end,
           'sales_count', coalesce(e.sales_count, 0)
         ) order by ta.name), '[]'::jsonb)
  into v_rows
  from ids
  join public.treasury_accounts ta on ta.id = ids.account_id and ta.company_id = v_company_id
  left join declared d on d.account_id = ids.account_id
  left join expected e on e.account_id = ids.account_id;

  select greatest(abs(v_cash_declared - v_cash_expected),
                  coalesce(max(abs((r ->> 'difference')::numeric)), 0))
  into v_max
  from jsonb_array_elements(v_rows) r
  where r ->> 'difference' is not null;
  v_max := coalesce(v_max, abs(v_cash_declared - v_cash_expected));

  perform pg_advisory_xact_lock(hashtext('pos_shift_count:' || p_pos_shift_id::text));
  select coalesce(max(attempt), 0) + 1 into v_attempt from public.pos_shift_count_checks where pos_shift_id = p_pos_shift_id;
  select cash_difference into v_first from public.pos_shift_count_checks where pos_shift_id = p_pos_shift_id and attempt = 1;

  insert into public.pos_shift_count_checks (
    company_id, branch_id, pos_shift_id, attempt, employee_id, declared, result,
    cash_difference, max_abs_difference, created_by
  ) values (
    v_company_id, v_shift.branch_id, p_pos_shift_id, v_attempt, v_employee, p_declared,
    jsonb_build_object('cash_expected', v_cash_expected, 'accounts', v_rows, 'detail', v_expected),
    v_cash_declared - v_cash_expected, v_max, v_user_id
  );

  return jsonb_build_object(
    'attempt', v_attempt,
    'cash_declared', v_cash_declared,
    'cash_expected', v_cash_expected,
    'cash_difference', v_cash_declared - v_cash_expected,
    'first_cash_difference', coalesce(v_first, v_cash_declared - v_cash_expected),
    'opening_cash', (v_expected ->> 'opening_cash')::numeric,
    'cash_sales', (v_expected ->> 'cash_sales')::numeric,
    'cash_movements', (v_expected ->> 'cash_movements')::numeric,
    'accounts', v_rows,
    'locked', v_locked
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.close_pos_shift(p_pos_shift_id uuid, p_closing_counted_cash numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_shift public.pos_shifts%rowtype;
  v_account record;
  v_summary jsonb := '[]'::jsonb;
  v_total numeric(14,2) := 0;
  v_cash_sales numeric(14,2) := 0;
  v_cash_movements numeric(14,2) := 0;
  v_cash_outflows numeric(14,2) := 0;
  v_cash_inflows numeric(14,2) := 0;
  v_cash_vales numeric(14,2) := 0;
  v_cash_supplier numeric(14,2) := 0;
  v_cash_withdrawals numeric(14,2) := 0;
  v_noncash_outflows numeric(14,2) := 0;
  v_expected_cash numeric(14,2);
  v_difference numeric(14,2);
  v_cash_account uuid;
  v_cashier text;
  v_difference_movement uuid;
  v_first_cash numeric(14,2);
begin
  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id
  from public.profiles
  where id = v_user_id and active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  select * into v_shift
  from public.pos_shifts
  where id = p_pos_shift_id and company_id = v_company_id
  for update;

  if not found then
    raise exception 'Turno inválido';
  end if;

  if v_shift.status <> 'open' then
    raise exception 'El turno ya está cerrado';
  end if;

  -- 280: si la caja ya se contó, se cierra con el efectivo del primer conteo.
  select (c.declared ->> 'cash')::numeric into v_first_cash from public.pos_shift_count_checks c
  where c.pos_shift_id = p_pos_shift_id order by c.attempt limit 1;
  if v_first_cash is not null then
    p_closing_counted_cash := v_first_cash;
  end if;

  for v_account in
    select psp.account_id, sum(psp.amount) as amount, count(distinct psp.sale_id) as sales_count
    from public.pos_sale_payments psp
    join public.pos_sales ps on ps.id = psp.sale_id
    where ps.pos_shift_id = p_pos_shift_id and ps.voided_at is null
    group by psp.account_id
  loop
    if v_account.amount > 0 then
      insert into public.treasury_movements (
        company_id, branch_id, account_id, direction, amount, movement_type,
        reference_type, reference_id, occurred_on, notes, created_by
      ) values (
        v_company_id, v_shift.branch_id, v_account.account_id, 'in', v_account.amount, 'venta',
        'pos_shift', p_pos_shift_id, public.today_ar(), 'Cierre de turno de mostrador', v_user_id
      );
    end if;
    v_total := v_total + v_account.amount;
    v_summary := v_summary || jsonb_build_object(
      'account_id', v_account.account_id,
      'amount', v_account.amount,
      'sales_count', v_account.sales_count
    );
  end loop;

  select coalesce(sum(psp.amount), 0) into v_cash_sales
  from public.pos_sale_payments psp
  join public.pos_sales ps on ps.id = psp.sale_id
  join public.treasury_accounts ta on ta.id = psp.account_id
  where ps.pos_shift_id = p_pos_shift_id and ps.voided_at is null and ta.payment_method = 'cash';

  select
    coalesce(sum(case when tm.direction = 'in' then tm.amount else -tm.amount end), 0),
    coalesce(sum(tm.amount) filter (where tm.direction = 'out'), 0),
    coalesce(sum(tm.amount) filter (where tm.direction = 'in'), 0),
    coalesce(sum(tm.amount) filter (where tm.direction = 'out' and tm.movement_type in ('vale_adelanto', 'vale_mercaderia')), 0),
    coalesce(sum(tm.amount) filter (where tm.direction = 'out' and tm.movement_type = 'pago_proveedor'), 0)
  into v_cash_movements, v_cash_outflows, v_cash_inflows, v_cash_vales, v_cash_supplier
  from public.treasury_movements tm
  join public.treasury_accounts ta on ta.id = tm.account_id
  where ta.payment_method = 'cash'
    and (
      (tm.reference_type = 'pos_shift' and tm.reference_id = p_pos_shift_id and tm.movement_type = 'ajuste')
      or tm.pos_shift_id = p_pos_shift_id
    );

  v_cash_withdrawals := public.pos_shift_withdrawals(p_pos_shift_id);
  v_cash_movements := v_cash_movements - v_cash_withdrawals;
  v_cash_outflows := v_cash_outflows + v_cash_withdrawals;

  select coalesce(sum(tm.amount), 0) into v_noncash_outflows
  from public.treasury_movements tm
  join public.treasury_accounts ta on ta.id = tm.account_id
  where ta.payment_method is distinct from 'cash'
    and tm.direction = 'out'
    and (
      (tm.reference_type = 'pos_shift' and tm.reference_id = p_pos_shift_id and tm.movement_type = 'ajuste')
      or tm.pos_shift_id = p_pos_shift_id
    );

  v_expected_cash := coalesce(v_shift.opening_cash, 0) + v_cash_sales + v_cash_movements;
  v_difference := case when p_closing_counted_cash is null then null else p_closing_counted_cash - v_expected_cash end;

  -- La diferencia va a Efectivo, así Tesorería queda igual a la plata real.
  if v_difference is not null and v_difference <> 0 then
    v_cash_account := public.pos_shift_cash_account(p_pos_shift_id);
    if v_cash_account is not null then
      select coalesce(
        (select full_name from public.employees where id = v_shift.cashier_employee_id),
        (select full_name from public.profiles where id = v_user_id),
        'cajero'
      ) into v_cashier;
      insert into public.treasury_movements (
        company_id, branch_id, account_id, direction, amount, movement_type,
        reference_type, reference_id, occurred_on, notes, created_by
      ) values (
        v_company_id, v_shift.branch_id, v_cash_account,
        case when v_difference > 0 then 'in' else 'out' end, abs(v_difference), 'ajuste',
        'pos_shift_close', p_pos_shift_id, public.today_ar(),
        case when v_difference > 0 then 'Sobrante de caja · ' else 'Faltante de caja · ' end || v_cashier,
        v_user_id
      )
      returning id into v_difference_movement;
    end if;
  end if;

  update public.pos_shifts
  set status = 'closed', closed_at = now(), closed_by = v_user_id, closing_counted_cash = p_closing_counted_cash
  where id = p_pos_shift_id;

  insert into public.audit_log (
    company_id, branch_id, user_id, action, entity_type, entity_id, new_data
  ) values (
    v_company_id, v_shift.branch_id, v_user_id, 'pos_shift.close', 'pos_shift', p_pos_shift_id::text,
    jsonb_build_object(
      'total', v_total, 'by_account', v_summary, 'opening_cash', v_shift.opening_cash,
      'cash_sales', v_cash_sales, 'cash_movements', v_cash_movements,
      'cash_outflows', v_cash_outflows, 'cash_inflows', v_cash_inflows,
      'cash_withdrawals', v_cash_withdrawals,
      'noncash_outflows', v_noncash_outflows, 'expected_cash', v_expected_cash,
      'counted_cash', p_closing_counted_cash, 'difference', v_difference,
      'difference_movement_id', v_difference_movement
    )
  );

  return jsonb_build_object(
    'total', v_total, 'by_account', v_summary,
    'opening_cash', coalesce(v_shift.opening_cash, 0), 'cash_sales', v_cash_sales,
    'cash_outflows', v_cash_outflows, 'cash_inflows', v_cash_inflows,
    'cash_vales', v_cash_vales, 'cash_supplier_payments', v_cash_supplier,
    'cash_withdrawals', v_cash_withdrawals,
    'noncash_outflows', v_noncash_outflows,
    'expected_cash', v_expected_cash, 'counted_cash', p_closing_counted_cash, 'difference', v_difference
  );
end;
$function$;

revoke all on function public.check_pos_shift_count(uuid, jsonb, uuid, text) from public, anon;
grant execute on function public.check_pos_shift_count(uuid, jsonb, uuid, text) to authenticated;
revoke all on function public.close_pos_shift(uuid, numeric) from public, anon;
grant execute on function public.close_pos_shift(uuid, numeric) to authenticated;

insert into public.schema_migrations (version) values ('280_cierre_caja_primer_conteo') on conflict do nothing;
