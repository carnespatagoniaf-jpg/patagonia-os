-- Adelanto con caja cerrada: baja Tesorería, entra una sola vez en la liquidación
-- y se puede anular solo mientras no esté liquidado. Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan) values
  ('00000000-0000-0000-0000-0000000f3191', 'Adelantos 319', 99319, 'full');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000f3192', '00000000-0000-0000-0000-0000000f3191', 'Local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000f3193', 'duenio@319');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000f3193', '00000000-0000-0000-0000-0000000f3191', '00000000-0000-0000-0000-0000000f3192', 'Dueño', 'owner');
insert into treasury_accounts (id, company_id, name, payment_method, initial_balance) values
  ('00000000-0000-0000-0000-0000000f3194', '00000000-0000-0000-0000-0000000f3191', 'Efectivo', 'cash', 10000),
  ('00000000-0000-0000-0000-0000000f319b', '00000000-0000-0000-0000-0000000f3191', 'Banco', 'digital', 5000);
insert into employees (id, company_id, branch_id, full_name, base_salary, salary_period) values
  ('00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f3191', '00000000-0000-0000-0000-0000000f3192', 'María', 30000, 'monthly');
insert into pos_shifts (id, company_id, branch_id, status, opened_by) values
  ('00000000-0000-0000-0000-0000000f3196', '00000000-0000-0000-0000-0000000f3191', '00000000-0000-0000-0000-0000000f3192', 'open', '00000000-0000-0000-0000-0000000f3193');

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000f3193', true);
set local role authenticated;

do $$ begin
  begin
    perform public.register_employee_advance(
      '00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f3194',
      public.today_ar() + 1, 1000, '00000000-0000-0000-0000-0000000f3198', 'Futuro');
    raise exception 'Se permitió un adelanto futuro';
  exception when raise_exception then
    if sqlerrm <> 'El adelanto no puede tener una fecha futura' then raise; end if;
  end;
  begin
    perform public.register_employee_advance(
      '00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f3194',
      public.today_ar(), 1000, '00000000-0000-0000-0000-0000000f3199', 'Desde caja abierta');
    raise exception 'Se permitió retirar efectivo de una caja abierta sin turno';
  exception when raise_exception then
    if sqlerrm <> 'Esa caja tiene un turno de Mostrador abierto. Cargá el adelanto desde Mostrador' then raise; end if;
  end;
end $$;

reset role;
update pos_shifts set status = 'closed' where id = '00000000-0000-0000-0000-0000000f3196';
set local role authenticated;

do $$
declare
  v_advance uuid;
  v_liquidation jsonb;
  v_balance numeric;
begin
  v_advance := public.register_employee_advance(
    '00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f3194',
    public.today_ar(), 1000, '00000000-0000-0000-0000-0000000f3197', 'A cuenta del sueldo');

  if public.register_employee_advance(
    '00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f3194',
    public.today_ar(), 1000, '00000000-0000-0000-0000-0000000f3197', 'A cuenta del sueldo') <> v_advance then
    raise exception 'El reintento no devolvió el mismo vale';
  end if;
  if (select count(*) from public.treasury_movements where reference_type = 'employee'
      and reference_id = '00000000-0000-0000-0000-0000000f3195' and movement_type = 'vale_adelanto') <> 1 then
    raise exception 'El reintento duplicó la salida de Tesorería';
  end if;
  begin
    perform public.register_employee_advance(
      '00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f3194',
      public.today_ar(), 2000, '00000000-0000-0000-0000-0000000f3197', 'A cuenta del sueldo');
    raise exception 'El mismo ID aceptó otro importe';
  exception when raise_exception then
    if sqlerrm <> 'Esta solicitud ya existe con otros datos' then raise; end if;
  end;

  if not exists (select 1 from public.pos_shift_outflows
    where id = v_advance and pos_shift_id is null and type = 'vale_adelanto'
      and amount = 1000 and payroll_liquidation_id is null) then
    raise exception 'No quedó el vale sin turno';
  end if;
  select balance into v_balance from public.treasury_balance
    where account_id = '00000000-0000-0000-0000-0000000f3194';
  if v_balance <> 9000 then raise exception 'El adelanto no bajó Tesorería: %', v_balance; end if;

  -- La función de Mostrador no puede saltarse la anulación específica.
  begin
    perform public.delete_pos_shift_outflow(v_advance, null);
    raise exception 'Mostrador borró un adelanto de Empleados';
  exception when raise_exception then
    if sqlerrm <> 'Los adelantos de Empleados se anulan desde Empleados' then raise; end if;
  end;

  v_liquidation := public.close_payroll_liquidation(
    '00000000-0000-0000-0000-0000000f3192', '00000000-0000-0000-0000-0000000f3195',
    public.today_ar(), public.today_ar());
  if (v_liquidation->>'vouchers_total')::numeric <> 1000 then
    raise exception 'La liquidación no descontó el adelanto: %', v_liquidation;
  end if;
  if (select payroll_liquidation_id from public.pos_shift_outflows where id = v_advance)
     is distinct from (v_liquidation->>'id')::uuid then
    raise exception 'El vale no quedó marcado como liquidado';
  end if;

  -- No se permite crear un vale con fecha que ya quedó liquidada.
  begin
    perform public.register_employee_advance(
      '00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f3194',
      public.today_ar(), 50, '00000000-0000-0000-0000-0000000f319a', 'Tardío');
    raise exception 'Se creó un adelanto en un período liquidado';
  exception when raise_exception then
    if sqlerrm <> 'Esa fecha ya fue liquidada. Elegí una fecha posterior a la última liquidación' then raise; end if;
  end;

  begin
    perform public.delete_employee_advance(v_advance);
    raise exception 'Se anuló un adelanto ya liquidado';
  exception when raise_exception then
    if sqlerrm <> 'El adelanto ya fue liquidado. Primero corregí esa liquidación' then raise; end if;
  end;

  perform public.delete_payroll_liquidation((v_liquidation->>'id')::uuid);
  perform public.delete_employee_advance(v_advance);
  if exists (select 1 from public.pos_shift_outflows where id = v_advance) then
    raise exception 'No se anuló el vale';
  end if;
  select balance into v_balance from public.treasury_balance
    where account_id = '00000000-0000-0000-0000-0000000f3194';
  if v_balance <> 10000 then raise exception 'No se restituyó Tesorería: %', v_balance; end if;

  -- También funciona con una cuenta digital, sin afectar la caja de efectivo.
  v_advance := public.register_employee_advance(
    '00000000-0000-0000-0000-0000000f3195', '00000000-0000-0000-0000-0000000f319b',
    public.today_ar(), 200, '00000000-0000-0000-0000-0000000f319c', 'Transferencia');
  select balance into v_balance from public.treasury_balance
    where account_id = '00000000-0000-0000-0000-0000000f319b';
  if v_balance <> 4800 then raise exception 'No salió del banco: %', v_balance; end if;
  perform public.delete_employee_advance(v_advance);
  select balance into v_balance from public.treasury_balance
    where account_id = '00000000-0000-0000-0000-0000000f319b';
  if v_balance <> 5000 then raise exception 'No se restituyó el banco: %', v_balance; end if;
end $$;

rollback;
