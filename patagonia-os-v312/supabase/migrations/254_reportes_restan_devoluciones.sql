-- 254: los reportes restan las devoluciones (Supermercado etapa 2, migración 253). Una devolución cuenta el día que se
-- hace (como un pago que se devuelve), no el día de la venta. Para las empresas sin devoluciones nada cambia: todas las
-- sumas nuevas dan 0.
--
--   * sales_by_product (115): cada renglón devuelto resta su cantidad, su importe (la parte del renglón, igual que la
--     venta) y su costo.
--   * pos_sales_by_day_account (185): resta lo devuelto en la cuenta en que se devolvió.
--   * period_result_report (151): Mostrador resta lo devuelto ('returns_total', 'returns_count' aparte) y las líneas
--     restan importe y costo devueltos.
--   * owner_today (186): las ventas de hoy restan las devoluciones de hoy.
--   * close_profitability_period (062): el total de Mostrador resta las devoluciones del período (inyectado en la
--     definición viva, como en 211/214).

-- 1) Ranking por producto --------------------------------------------------------------------------------------------
create or replace function public.sales_by_product(p_branch_id uuid, p_from timestamptz, p_to timestamptz)
returns table (
  product_id uuid,
  product_name text,
  product_code text,
  unit text,
  category_id uuid,
  category_name text,
  quantity numeric,
  amount numeric,
  lines bigint,
  cost numeric,
  estimated_cost_lines bigint,
  missing_cost_lines bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_role text;
begin
  select pr.company_id, pr.role into v_company_id, v_role
  from public.profiles pr
  where pr.id = auth.uid() and pr.active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  if v_role not in ('owner', 'admin', 'manager', 'readonly') then
    raise exception 'No autorizado para ver reportes';
  end if;

  if p_branch_id is not null and not exists (
    select 1 from public.branches b where b.id = p_branch_id and b.company_id = v_company_id
  ) then
    raise exception 'Sucursal inválida';
  end if;

  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Período inválido';
  end if;

  if p_to - p_from > interval '400 days' then
    raise exception 'Elegí un período de hasta un año';
  end if;

  return query
  select
    x.product_id, x.pname, x.code, x.unit, x.category_id, x.cname,
    sum(x.qty)::numeric, sum(x.amount)::numeric, sum(x.lines)::bigint, sum(x.cost)::numeric,
    sum(x.est)::bigint, sum(x.missing)::bigint
  from (
    select
      i.product_id,
      coalesce(p.name, case when i.source = 'scale_total' then 'Tickets de total de la balanza' else 'Vendido sin código' end) as pname,
      p.code, p.unit, p.category_id, pc.name as cname,
      i.quantity as qty,
      coalesce(i.line_total, i.quantity * i.unit_price - coalesce(i.discount_amount, 0)) as amount,
      1 as lines,
      case when i.product_id is null then 0 else i.quantity * coalesce(i.unit_cost, p.cost, 0) end as cost,
      (i.product_id is not null and i.unit_cost is null)::int as est,
      (i.product_id is not null and coalesce(i.unit_cost, p.cost, 0) <= 0)::int as missing
    from public.pos_sale_items i
    join public.pos_sales s on s.id = i.sale_id
    left join public.products p on p.id = i.product_id
    left join public.product_categories pc on pc.id = p.category_id
    where s.company_id = v_company_id
      and (p_branch_id is null or s.branch_id = p_branch_id)
      and s.voided_at is null
      and s.created_at >= p_from
      and s.created_at <= p_to
    union all
    -- Devoluciones (253): restan en el día que se hacen.
    select
      i.product_id,
      coalesce(p.name, case when i.source = 'scale_total' then 'Tickets de total de la balanza' else 'Vendido sin código' end),
      p.code, p.unit, p.category_id, pc.name,
      -ri.quantity,
      -(coalesce(i.line_total, i.quantity * i.unit_price - coalesce(i.discount_amount, 0)) * ri.quantity / nullif(i.quantity, 0)),
      0,
      -(case when i.product_id is null then 0 else ri.quantity * coalesce(i.unit_cost, p.cost, 0) end),
      0,
      0
    from public.pos_sale_return_items ri
    join public.pos_sale_returns r on r.id = ri.return_id
    join public.pos_sale_items i on i.id = ri.sale_item_id
    left join public.products p on p.id = i.product_id
    left join public.product_categories pc on pc.id = p.category_id
    where r.company_id = v_company_id
      and (p_branch_id is null or r.branch_id = p_branch_id)
      and r.created_at >= p_from
      and r.created_at <= p_to
  ) x
  group by 1, 2, 3, 4, 5, 6;
end;
$$;
revoke all on function public.sales_by_product(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.sales_by_product(uuid, timestamptz, timestamptz) to authenticated;

-- 2) Ventas por día y cuenta -----------------------------------------------------------------------------------------
create or replace function public.pos_sales_by_day_account(p_branch_id uuid, p_from date, p_to date)
returns table (sale_date date, account_id uuid, amount numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company_id uuid := public.current_company_id();
begin
  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company_id) then
    raise exception 'Sucursal inválida';
  end if;

  return query
  select x.d, x.acc, sum(x.amt)
  from (
    select (s.created_at at time zone 'America/Argentina/Buenos_Aires')::date as d, pp.account_id as acc, pp.amount as amt
    from public.pos_sales s
    join public.pos_sale_payments pp on pp.sale_id = s.id
    where s.company_id = v_company_id
      and s.branch_id = p_branch_id
      and s.voided_at is null
      and s.created_at >= (p_from::timestamp at time zone 'America/Argentina/Buenos_Aires')
      and s.created_at < ((p_to + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires')
    union all
    select (r.created_at at time zone 'America/Argentina/Buenos_Aires')::date, r.refund_account_id, -r.total
    from public.pos_sale_returns r
    where r.company_id = v_company_id
      and r.branch_id = p_branch_id
      and r.refund_account_id is not null
      and r.created_at >= (p_from::timestamp at time zone 'America/Argentina/Buenos_Aires')
      and r.created_at < ((p_to + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires')
  ) x
  group by 1, 2;
end;
$$;
revoke all on function public.pos_sales_by_day_account(uuid, date, date) from public, anon;
grant execute on function public.pos_sales_by_day_account(uuid, date, date) to authenticated;

-- 3) Resultado del período -------------------------------------------------------------------------------------------
create or replace function public.period_result_report(p_branch_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_role text;
  v_sales jsonb;
  v_expenses jsonb;
  v_adjustments jsonb;
  v_carcass jsonb;
  v_wastes jsonb;
  v_returns_total numeric;
  v_returns_count integer;
  v_ar constant text := 'America/Argentina/Buenos_Aires';
begin
  select pr.company_id, pr.role into v_company_id, v_role
  from public.profiles pr
  where pr.id = auth.uid() and pr.active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  if v_role not in ('owner', 'admin') then
    raise exception 'Solo el dueño o un administrador';
  end if;

  if p_branch_id is null or not exists (
    select 1 from public.branches b where b.id = p_branch_id and b.company_id = v_company_id
  ) then
    raise exception 'Sucursal inválida';
  end if;

  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Período inválido';
  end if;

  if p_to - p_from > 400 then
    raise exception 'Elegí un período de hasta un año';
  end if;

  -- Devoluciones (253) del período: restan a Mostrador el día que se hacen.
  select coalesce(sum(r.total), 0), count(*) into v_returns_total, v_returns_count
  from public.pos_sale_returns r
  where r.company_id = v_company_id and r.branch_id = p_branch_id
    and (r.created_at at time zone v_ar)::date between p_from and p_to;

  select jsonb_build_object(
    'mostrador_total', coalesce((
      select sum(s.total) from public.pos_sales s
      where s.company_id = v_company_id and s.branch_id = p_branch_id and s.voided_at is null
        and (s.created_at at time zone v_ar)::date between p_from and p_to), 0) - v_returns_total,
    'mostrador_sales', coalesce((
      select count(*) from public.pos_sales s
      where s.company_id = v_company_id and s.branch_id = p_branch_id and s.voided_at is null
        and (s.created_at at time zone v_ar)::date between p_from and p_to), 0),
    'returns_total', v_returns_total,
    'returns_count', v_returns_count,
    'lines', (
      select jsonb_build_object(
        'identified_amount', coalesce(sum(l.amount) filter (where l.product_id is not null), 0),
        'identified_cost', coalesce(sum(l.cost) filter (where l.product_id is not null), 0),
        'unidentified_amount', coalesce(sum(l.amount) filter (where l.product_id is null), 0),
        'missing_cost_amount', coalesce(sum(l.amount) filter (where l.product_id is not null and l.unit_cost <= 0), 0)
      )
      from (
        select i.product_id,
          coalesce(i.line_total, i.quantity * i.unit_price - coalesce(i.discount_amount, 0)) as amount,
          case when i.product_id is null then 0 else i.quantity * coalesce(i.unit_cost, p.cost, 0) end as cost,
          coalesce(i.unit_cost, p.cost, 0) as unit_cost
        from public.pos_sale_items i
        join public.pos_sales s on s.id = i.sale_id
        left join public.products p on p.id = i.product_id
        where s.company_id = v_company_id and s.branch_id = p_branch_id and s.voided_at is null
          and (s.created_at at time zone v_ar)::date between p_from and p_to
        union all
        select i.product_id,
          -(coalesce(i.line_total, i.quantity * i.unit_price - coalesce(i.discount_amount, 0)) * ri.quantity / nullif(i.quantity, 0)),
          -(case when i.product_id is null then 0 else ri.quantity * coalesce(i.unit_cost, p.cost, 0) end),
          coalesce(i.unit_cost, p.cost, 0)
        from public.pos_sale_return_items ri
        join public.pos_sale_returns r on r.id = ri.return_id
        join public.pos_sale_items i on i.id = ri.sale_item_id
        left join public.products p on p.id = i.product_id
        where r.company_id = v_company_id and r.branch_id = p_branch_id
          and (r.created_at at time zone v_ar)::date between p_from and p_to
      ) l
    ),
    'account_total', coalesce((
      select sum(cc.amount) from public.customer_charges cc
      join public.customers c on c.id = cc.customer_id
      where cc.company_id = v_company_id and c.branch_id = p_branch_id
        and cc.charge_date between p_from and p_to), 0),
    'account_items_cost', coalesce((
      select sum(-m.quantity * coalesce(p.cost, 0)) from public.inventory_movements m
      join public.customer_charges cc on cc.id = m.reference_id
      join public.customers c on c.id = cc.customer_id
      join public.products p on p.id = m.product_id
      where m.company_id = v_company_id and m.branch_id = p_branch_id
        and m.reference_type in ('customer_charge', 'customer_charge_void')
        and cc.charge_date between p_from and p_to), 0),
    'account_without_items', coalesce((
      select sum(cc.amount) from public.customer_charges cc
      join public.customers c on c.id = cc.customer_id
      where cc.company_id = v_company_id and c.branch_id = p_branch_id
        and cc.charge_date between p_from and p_to
        and not exists (select 1 from public.inventory_movements m where m.reference_id = cc.id and m.reference_type = 'customer_charge')), 0),
    'turnos_total', coalesce((
      select sum(ss.amount) from public.shift_sales ss
      join public.shift_registers sr on sr.id = ss.shift_id
      where sr.company_id = v_company_id and sr.branch_id = p_branch_id
        and sr.shift_date between p_from and p_to), 0)
  ) into v_sales;

  select coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'category', x.category, 'amount', x.amount, 'count', x.n) order by x.amount desc), '[]'::jsonb)
  into v_expenses
  from (
    select
      case when t.movement_type = 'gasto' then 'gasto' else 'sueldos' end as kind,
      case when t.movement_type = 'gasto' then coalesce(nullif(t.category, ''), 'otro') else t.movement_type end as category,
      sum(t.amount) as amount,
      count(*) as n
    from public.treasury_movements t
    where t.company_id = v_company_id and t.branch_id = p_branch_id
      and t.direction = 'out'
      and t.movement_type in ('gasto', 'sueldo', 'vale_adelanto', 'vale_mercaderia')
      and t.occurred_on between p_from and p_to
    group by 1, 2
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
      'product_id', a.product_id, 'product_name', a.name, 'product_code', a.code, 'unit', a.unit,
      'lost_qty', a.lost_qty, 'lost_value', a.lost_value, 'found_qty', a.found_qty, 'found_value', a.found_value,
      'count', a.n, 'reasons', a.reasons
    ) order by a.lost_value desc, a.found_value desc), '[]'::jsonb)
  into v_adjustments
  from (
    select m.product_id, p.name, p.code, p.unit,
      coalesce(sum(-m.quantity) filter (where m.quantity < 0), 0) as lost_qty,
      coalesce(sum(-m.quantity * coalesce(p.cost, 0)) filter (where m.quantity < 0), 0) as lost_value,
      coalesce(sum(m.quantity) filter (where m.quantity > 0), 0) as found_qty,
      coalesce(sum(m.quantity * coalesce(p.cost, 0)) filter (where m.quantity > 0), 0) as found_value,
      count(*) as n,
      (array_agg(distinct left(m.reason, 80)) filter (where nullif(trim(m.reason), '') is not null))[1:3] as reasons
    from public.inventory_movements m
    join public.products p on p.id = m.product_id
    where m.company_id = v_company_id and m.branch_id = p_branch_id
      and m.movement_type = 'adjustment'
      and coalesce(m.reference_type, '') <> 'stock_source_link'
      and (m.created_at at time zone v_ar)::date between p_from and p_to
    group by 1, 2, 3, 4
  ) a;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'date', b.batch_date, 'animal_type', b.animal_type, 'supplier', sp.name,
      'total_weight', b.total_weight, 'total_cost', b.total_cost,
      'cuts_weight', coalesce(c.w, 0), 'cuts', coalesce(c.n, 0)
    ) order by b.batch_date desc, b.created_at desc), '[]'::jsonb)
  into v_carcass
  from public.carcass_batches b
  left join public.suppliers sp on sp.id = b.supplier_id
  left join lateral (select sum(cu.weight) w, count(*) n from public.carcass_cuts cu where cu.batch_id = b.id) c on true
  where b.company_id = v_company_id and b.branch_id = p_branch_id
    and b.batch_date between p_from and p_to;

  select coalesce(jsonb_agg(jsonb_build_object(
      'product_id', w.product_id, 'product_name', w.name, 'product_code', w.code, 'unit', w.unit,
      'reason', w.reason, 'quantity', w.quantity, 'value', w.value, 'count', w.n
    ) order by w.value desc), '[]'::jsonb)
  into v_wastes
  from (
    select sw.product_id, p.name, p.code, p.unit, sw.reason,
      sum(sw.quantity) as quantity, sum(sw.quantity * sw.unit_cost) as value, count(*) as n
    from public.stock_wastes sw
    join public.products p on p.id = sw.product_id
    where sw.company_id = v_company_id and sw.branch_id = p_branch_id and sw.voided_at is null
      and (sw.created_at at time zone v_ar)::date between p_from and p_to
    group by 1, 2, 3, 4, 5
  ) w;

  return jsonb_build_object('sales', v_sales, 'expenses', v_expenses, 'stock_adjustments', v_adjustments, 'carcass', v_carcass, 'wastes', v_wastes);
end;
$$;
revoke all on function public.period_result_report(uuid, date, date) from public, anon;
grant execute on function public.period_result_report(uuid, date, date) to authenticated;

-- 4) Hoy (Inicio del dueño) ------------------------------------------------------------------------------------------
create or replace function public.owner_today()
returns table (
  branch_id uuid,
  branch_name text,
  is_vehicle boolean,
  sales_total numeric,
  sales_count integer,
  last_sale_at timestamptz,
  voided_count integer,
  voided_total numeric,
  open_since timestamptz,
  open_cashier text,
  closes_today integer,
  close_difference numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_role text;
  v_from timestamptz := (public.today_ar()::timestamp at time zone 'America/Argentina/Buenos_Aires');
begin
  select company_id, role into v_company_id, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;
  if v_role not in ('owner', 'admin') then
    raise exception 'Solo el dueño o un administrador';
  end if;

  return query
  select
    b.id,
    b.name,
    coalesce(b.is_vehicle, false),
    coalesce(sales.total, 0) - coalesce(returned.total, 0),
    coalesce(sales.n, 0)::integer,
    sales.last_at,
    coalesce(voided.n, 0)::integer,
    coalesce(voided.total, 0),
    open_shift.opened_at,
    open_shift.cashier,
    coalesce(closes.n, 0)::integer,
    closes.difference
  from public.branches b
  left join lateral (
    select sum(s.total) as total, count(*) as n, max(s.created_at) as last_at
    from public.pos_sales s
    where s.company_id = v_company_id and s.branch_id = b.id and s.created_at >= v_from and s.voided_at is null
  ) sales on true
  left join lateral (
    -- Devoluciones de hoy (253).
    select sum(r.total) as total
    from public.pos_sale_returns r
    where r.company_id = v_company_id and r.branch_id = b.id and r.created_at >= v_from
  ) returned on true
  left join lateral (
    select sum(s.total) as total, count(*) as n
    from public.pos_sales s
    where s.company_id = v_company_id and s.branch_id = b.id and s.voided_at >= v_from
  ) voided on true
  left join lateral (
    select sh.opened_at, coalesce(e.full_name, nullif(sh.cashier_name, ''), p.full_name) as cashier
    from public.pos_shifts sh
    left join public.employees e on e.id = sh.cashier_employee_id
    left join public.profiles p on p.id = sh.opened_by
    where sh.company_id = v_company_id and sh.branch_id = b.id and sh.status = 'open'
    order by sh.opened_at desc
    limit 1
  ) open_shift on true
  left join lateral (
    select
      count(*) as n,
      sum((
        select coalesce(sum(case when t.direction = 'in' then t.amount else -t.amount end), 0)
        from public.treasury_movements t
        where t.company_id = v_company_id and t.reference_type = 'pos_shift_close' and t.reference_id = sh.id
      )) as difference
    from public.pos_shifts sh
    where sh.company_id = v_company_id and sh.branch_id = b.id and sh.status = 'closed' and sh.closed_at >= v_from
  ) closes on true
  where b.company_id = v_company_id and b.active = true
  order by coalesce(b.is_vehicle, false), b.name;
end;
$$;
revoke all on function public.owner_today() from public, anon;
grant execute on function public.owner_today() to authenticated;

-- 5) Cierre de rentabilidad: el total de Mostrador resta las devoluciones del período (en la definición viva).
do $mig$
declare
  v_def text := pg_get_functiondef('public.close_profitability_period(uuid,date,date,numeric,numeric)'::regprocedure);
  v_anchor constant text := 'v_sales_total := v_sales_total + v_customer_charges_total + v_mostrador_total;';
begin
  if position('pos_sale_returns' in v_def) > 0 then return; end if;
  if position(v_anchor in v_def) = 0 then
    raise exception 'close_profitability_period no tiene la forma esperada';
  end if;
  execute replace(v_def, v_anchor,
    'v_mostrador_total := v_mostrador_total - coalesce((select sum(r.total) from public.pos_sale_returns r'
    || ' where r.branch_id = p_branch_id and r.company_id = v_company_id'
    || ' and r.created_at::date between p_period_start and p_period_end), 0);' || chr(10) || '  ' || v_anchor);
end
$mig$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('254_reportes_restan_devoluciones') on conflict do nothing;
