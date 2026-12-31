-- Adelantos desde Empleados: efectivo o cuenta digital, sin abrir Mostrador.
-- Reutiliza el vale que ya consume close_payroll_liquidation (066/212).
-- pos_shift_id NULL distingue estos vales de los cargados en un turno.
alter table public.pos_shift_outflows alter column pos_shift_id drop not null;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'pos_shift_outflows_sin_turno_solo_adelanto') then
    alter table public.pos_shift_outflows
      add constraint pos_shift_outflows_sin_turno_solo_adelanto
      check (pos_shift_id is not null or (type = 'vale_adelanto' and treasury_movement_id is not null));
  end if;
end $$;

-- Evita dejar expuesta una firma anterior sin clave de reintento si el SQL
-- se había ejecutado parcialmente durante una prueba.
drop function if exists public.register_employee_advance(uuid,uuid,date,numeric,text);

create or replace function public.register_employee_advance(
  p_employee_id uuid,
  p_account_id uuid,
  p_advance_date date,
  p_amount numeric,
  p_request_id uuid,
  p_detail text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_role text;
  v_branch_id uuid;
  v_employee_name text;
  v_movement_id uuid;
  v_detail text;
  v_existing public.pos_shift_outflows%rowtype;
begin
  perform public.require_plan('estandar');
  select company_id, role into v_company_id, v_role
  from public.profiles where id = v_user_id and active = true;
  if v_company_id is null or v_role not in ('owner', 'admin', 'manager') then
    raise exception 'No autorizado para registrar adelantos';
  end if;

  select branch_id, full_name into v_branch_id, v_employee_name
  from public.employees
  where id = p_employee_id and company_id = v_company_id and active = true
  for update;
  if v_branch_id is null or not public.my_branch_allowed(v_branch_id) then
    raise exception 'Empleado inválido para esta sucursal';
  end if;
  if p_advance_date is null then raise exception 'Indicá la fecha del adelanto'; end if;
  if p_advance_date > public.today_ar() then raise exception 'El adelanto no puede tener una fecha futura'; end if;
  if p_amount is null or p_amount <= 0 or round(p_amount, 2) <> p_amount then
    raise exception 'El adelanto debe ser mayor que cero y tener hasta dos decimales';
  end if;
  if p_request_id is null then raise exception 'Falta el identificador de la solicitud'; end if;
  v_detail := left(coalesce(nullif(trim(p_detail), ''), 'Adelanto de sueldo'), 200);

  -- Un reintento por pérdida de conexión devuelve el mismo vale, sin otra salida.
  -- El bloqueo del empleado serializa dos pedidos simultáneos con el mismo ID.
  select * into v_existing from public.pos_shift_outflows where id = p_request_id;
  if found then
    if v_existing.company_id = v_company_id and v_existing.employee_id = p_employee_id
       and v_existing.account_id = p_account_id and v_existing.outflow_date = p_advance_date
       and v_existing.amount = p_amount and v_existing.detail = v_detail
       and v_existing.pos_shift_id is null and v_existing.type = 'vale_adelanto' then
      return p_request_id;
    end if;
    raise exception 'Esta solicitud ya existe con otros datos';
  end if;
  if not exists (
    select 1 from public.treasury_accounts a
    where a.id = p_account_id and a.company_id = v_company_id and a.active = true
      and a.cheque_role is null and (a.branch_id is null or a.branch_id = v_branch_id)
  ) then raise exception 'Elegí una cuenta de pago activa de esta sucursal'; end if;

  -- Un retiro del cajón durante un turno abierto debe llevar pos_shift_id
  -- para que entre en el arqueo. Ese caso se registra desde Mostrador.
  if exists (
    select 1 from public.treasury_accounts a
    join public.pos_shifts s on s.company_id = v_company_id and s.branch_id = v_branch_id and s.status = 'open'
    where a.id = p_account_id and a.payment_method = 'cash' and not coalesce(a.is_safe, false)
  ) then raise exception 'Esa caja tiene un turno de Mostrador abierto. Cargá el adelanto desde Mostrador'; end if;

  -- Un vale con fecha de un período ya liquidado quedaría pendiente para siempre.
  if exists (
    select 1 from public.payroll_liquidations l
    where l.employee_id = p_employee_id and l.company_id = v_company_id
      and l.period_end >= p_advance_date
  ) then raise exception 'Esa fecha ya fue liquidada. Elegí una fecha posterior a la última liquidación'; end if;

  insert into public.treasury_movements (
    company_id, branch_id, account_id, direction, amount, movement_type,
    reference_type, reference_id, occurred_on, notes, created_by
  ) values (
    v_company_id, v_branch_id, p_account_id, 'out', p_amount, 'vale_adelanto',
    'employee', p_employee_id, p_advance_date, v_detail || ' · ' || v_employee_name, v_user_id
  ) returning id into v_movement_id;

  insert into public.pos_shift_outflows (
    id, pos_shift_id, company_id, branch_id, outflow_date, account_id, type,
    amount, detail, employee_id, treasury_movement_id, created_by
  ) values (
    p_request_id, null, v_company_id, v_branch_id, p_advance_date, p_account_id, 'vale_adelanto',
    p_amount, v_detail, p_employee_id, v_movement_id, v_user_id
  );

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company_id, v_branch_id, v_user_id, 'employee.advance.create', 'pos_shift_outflow', p_request_id::text,
          jsonb_build_object('employee_id', p_employee_id, 'account_id', p_account_id, 'date', p_advance_date, 'amount', p_amount));
  return p_request_id;
end;
$$;

revoke all on function public.register_employee_advance(uuid,uuid,date,numeric,uuid,text) from public, anon;
grant execute on function public.register_employee_advance(uuid,uuid,date,numeric,uuid,text) to authenticated;

create or replace function public.delete_employee_advance(p_advance_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_role text;
  v_employee_id uuid;
  v_movement_id uuid;
  v_row public.pos_shift_outflows%rowtype;
begin
  select company_id, role into v_company_id, v_role
  from public.profiles where id = v_user_id and active = true;
  if v_company_id is null or v_role not in ('owner', 'admin', 'manager') then
    raise exception 'No autorizado para anular adelantos';
  end if;
  -- close_payroll_liquidation bloquea el empleado antes de sumar los vales.
  -- Tomar ese mismo bloqueo evita que una anulación cambie el total a mitad del cierre.
  select e.id into v_employee_id
  from public.employees e
  join public.pos_shift_outflows o on o.employee_id = e.id
  where o.id = p_advance_id and o.company_id = v_company_id and e.company_id = v_company_id
    and o.pos_shift_id is null and o.type = 'vale_adelanto'
  for update of e;
  if v_employee_id is null then raise exception 'Adelanto inválido'; end if;
  select * into v_row from public.pos_shift_outflows
  where id = p_advance_id and company_id = v_company_id and pos_shift_id is null and type = 'vale_adelanto'
  for update;
  if v_row.id is null or not public.my_branch_allowed(v_row.branch_id) then
    raise exception 'Adelanto inválido';
  end if;
  if v_row.payroll_liquidation_id is not null then
    raise exception 'El adelanto ya fue liquidado. Primero corregí esa liquidación';
  end if;
  if v_row.treasury_movement_id is null then
    raise exception 'El adelanto no tiene una salida de Tesorería vinculada';
  end if;
  select id into v_movement_id from public.treasury_movements
  where id = v_row.treasury_movement_id and company_id = v_company_id for update;
  if v_movement_id is null then raise exception 'No se encontró la salida de Tesorería del adelanto'; end if;
  if public.treasury_movement_reconciled(v_movement_id) then
    raise exception 'El adelanto ya está conciliado con el banco. Primero deshacé la conciliación';
  end if;
  delete from public.pos_shift_outflows where id = v_row.id;
  delete from public.treasury_movements where id = v_movement_id and company_id = v_company_id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data)
  values (v_company_id, v_row.branch_id, v_user_id, 'employee.advance.delete', 'pos_shift_outflow', v_row.id::text,
          jsonb_build_object('employee_id', v_row.employee_id, 'amount', v_row.amount, 'account_id', v_row.account_id));
end;
$$;

revoke all on function public.delete_employee_advance(uuid) from public, anon;
grant execute on function public.delete_employee_advance(uuid) to authenticated;

-- La función vieja de Mostrador también puede borrar por ID. No debe saltar
-- las verificaciones de liquidación y conciliación del nuevo adelanto.
create or replace function public.delete_pos_shift_outflow(p_id uuid, p_auth_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_movement_id uuid;
  v_branch_id uuid;
  v_matches boolean;
begin
  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select profiles.company_id into v_company_id
  from public.profiles
  where profiles.id = v_user_id and profiles.active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  select treasury_movement_id, branch_id into v_movement_id, v_branch_id
  from public.pos_shift_outflows
  where id = p_id and company_id = v_company_id
  for update;

  if v_branch_id is null then
    raise exception 'Salida inválida';
  end if;

  if exists (
    select 1 from public.pos_shift_outflows
    where id = p_id and company_id = v_company_id and pos_shift_id is null
  ) then
    raise exception 'Los adelantos de Empleados se anulan desde Empleados';
  end if;

  v_matches := public.pos_void_pin_matches(v_company_id, p_auth_pin);
  if v_matches is not null then
    if p_auth_pin is null then
      raise exception 'Para borrar hace falta el PIN de autorización (si no lo pide, recargá la página con F5)';
    end if;
    if public.pos_void_pin_locked(v_company_id) then
      return jsonb_build_object('ok', false, 'error', 'Demasiados intentos con el PIN equivocado. Esperá 15 minutos.');
    end if;
    if not v_matches then
      insert into public.pos_void_pin_failures (company_id, created_by) values (v_company_id, v_user_id);
      return jsonb_build_object('ok', false, 'error', 'PIN de autorización incorrecto.');
    end if;
  end if;

  delete from public.pos_shift_outflows where id = p_id;

  if v_movement_id is not null then
    delete from public.treasury_movements where id = v_movement_id;
  end if;

  insert into public.audit_log (
    company_id, branch_id, user_id, action, entity_type, entity_id, new_data
  ) values (
    v_company_id, v_branch_id, v_user_id, 'pos_shift_outflow.delete', 'pos_shift_outflow', p_id::text,
    jsonb_build_object('with_pin', v_matches is not null)
  );

  return jsonb_build_object('ok', true, 'id', p_id);
end;
$$;

revoke all on function public.delete_pos_shift_outflow(uuid, text) from public, anon;
grant execute on function public.delete_pos_shift_outflow(uuid, text) to authenticated;

insert into public.schema_migrations (version) values ('319_adelanto_empleados_sin_turno') on conflict do nothing;
