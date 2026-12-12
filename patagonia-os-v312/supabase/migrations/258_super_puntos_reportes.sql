-- 258: Supermercado, etapa 7 (pedido del dueño 01/12/2026): reportes de cadena y programa de puntos.
--
-- 1) chain_report(desde, hasta): para el dueño o un administrador.
--      * branches: por sucursal, ventas (menos devoluciones, 253/254), tickets, ticket promedio y margen (venta − costo).
--      * products: por producto (toda la empresa), vendido en el período, stock de todas las sucursales, días de stock
--        al ritmo de venta y última venta.
--      * stale: productos con stock que no se vendieron en el período (lo que inmoviliza plata), por valor al costo.
-- 2) PUNTOS (loyalty_*): el cliente se identifica en la caja (número de cliente = número de tarjeta, DNI/CUIT o
--    teléfono). Cada venta suma puntos según el total (loyalty_apply, calculado en la base con el total real de la
--    venta, una sola vez por venta); canjear descuenta puntos y la caja lo aplica como descuento del ticket. Solo
--    clientes ya cargados (con su consentimiento: ver docs/SUPERMERCADO.md, Ley 25.326).

-- 1) Reporte de cadena -----------------------------------------------------------------------------------------------
create or replace function public.chain_report(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_ar constant text := 'America/Argentina/Buenos_Aires';
  v_days integer;
  v_branches jsonb;
  v_products jsonb;
  v_stale jsonb;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Período inválido'; end if;
  if p_to - p_from > 400 then raise exception 'Elegí un período de hasta un año'; end if;
  v_days := p_to - p_from + 1;

  select coalesce(jsonb_agg(x order by x->>'name'), '[]'::jsonb) into v_branches
  from (
    select jsonb_build_object(
      'branch_id', b.id, 'name', b.name,
      'sales', coalesce(s.total, 0) - coalesce(r.total, 0),
      'tickets', coalesce(s.n, 0),
      'avg_ticket', case when coalesce(s.n, 0) > 0 then round(s.total / s.n) else 0 end,
      'returns', coalesce(r.total, 0),
      'cost', coalesce(c.cost, 0) - coalesce(r.cost, 0),
      'margin', coalesce(s.total, 0) - coalesce(r.total, 0) - (coalesce(c.cost, 0) - coalesce(r.cost, 0))
    ) as x
    from public.branches b
    left join lateral (
      select sum(ps.total) as total, count(*) as n from public.pos_sales ps
      where ps.company_id = v_company and ps.branch_id = b.id and ps.voided_at is null
        and (ps.created_at at time zone v_ar)::date between p_from and p_to
    ) s on true
    left join lateral (
      select sum(i.quantity * coalesce(i.unit_cost, p.cost, 0)) as cost
      from public.pos_sale_items i join public.pos_sales ps on ps.id = i.sale_id
      left join public.products p on p.id = i.product_id
      where ps.company_id = v_company and ps.branch_id = b.id and ps.voided_at is null and i.product_id is not null
        and (ps.created_at at time zone v_ar)::date between p_from and p_to
    ) c on true
    left join lateral (
      select sum(rr.total) as total,
             (select sum(ri.quantity * coalesce(si.unit_cost, p.cost, 0))
              from public.pos_sale_return_items ri join public.pos_sale_items si on si.id = ri.sale_item_id
              left join public.products p on p.id = si.product_id
              join public.pos_sale_returns r2 on r2.id = ri.return_id
              where r2.company_id = v_company and r2.branch_id = b.id and (r2.created_at at time zone v_ar)::date between p_from and p_to) as cost
      from public.pos_sale_returns rr
      where rr.company_id = v_company and rr.branch_id = b.id and (rr.created_at at time zone v_ar)::date between p_from and p_to
    ) r on true
    where b.company_id = v_company and b.active and not coalesce(b.is_vehicle, false)
  ) t;

  -- Vendido por producto (menos devuelto), stock de toda la empresa y última venta.
  with sold as (
    select i.product_id, sum(i.quantity) as qty, sum(coalesce(i.line_total, 0)) as amount
    from public.pos_sale_items i join public.pos_sales ps on ps.id = i.sale_id
    where ps.company_id = v_company and ps.voided_at is null and i.product_id is not null
      and (ps.created_at at time zone v_ar)::date between p_from and p_to
    group by 1
  ), returned as (
    select si.product_id, sum(ri.quantity) as qty
    from public.pos_sale_return_items ri join public.pos_sale_items si on si.id = ri.sale_item_id
    join public.pos_sale_returns r on r.id = ri.return_id
    where r.company_id = v_company and si.product_id is not null and (r.created_at at time zone v_ar)::date between p_from and p_to
    group by 1
  ), stock as (
    select m.product_id, sum(m.quantity) as qty from public.inventory_movements m where m.company_id = v_company group by 1
  ), last_sale as (
    select i.product_id, max(ps.created_at) as at
    from public.pos_sale_items i join public.pos_sales ps on ps.id = i.sale_id
    where ps.company_id = v_company and ps.voided_at is null and i.product_id is not null
    group by 1
  ), base as (
    select p.id, p.code, p.name, p.unit, p.cost,
      coalesce(sd.qty, 0) - coalesce(rt.qty, 0) as qty, coalesce(sd.amount, 0) as amount,
      coalesce(st.qty, 0) as stock, ls.at as last_sale
    from public.products p
    left join sold sd on sd.product_id = p.id
    left join returned rt on rt.product_id = p.id
    left join stock st on st.product_id = p.id
    left join last_sale ls on ls.product_id = p.id
    where p.company_id = v_company and p.active and p.stock_source_id is null
  )
  select
    coalesce((select jsonb_agg(jsonb_build_object(
        'product_id', b.id, 'code', b.code, 'name', b.name, 'unit', b.unit, 'sold', b.qty, 'amount', b.amount, 'stock', b.stock,
        'days_of_stock', case when b.qty > 0 then round(greatest(b.stock, 0) / (b.qty / v_days), 1) end,
        'last_sale', b.last_sale) order by b.qty desc)
      from (select * from base where qty > 0 order by qty desc limit 300) b), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object(
        'product_id', b.id, 'code', b.code, 'name', b.name, 'unit', b.unit, 'stock', b.stock,
        'value', round(b.stock * coalesce(b.cost, 0)), 'last_sale', b.last_sale) order by b.stock * coalesce(b.cost, 0) desc)
      from (select * from base where qty <= 0 and stock > 0 order by stock * coalesce(cost, 0) desc limit 300) b), '[]'::jsonb)
  into v_products, v_stale;

  return jsonb_build_object('days', v_days, 'branches', v_branches, 'products', v_products, 'stale', v_stale);
end;
$$;
revoke all on function public.chain_report(date, date) from public, anon;
grant execute on function public.chain_report(date, date) to authenticated;

-- 2) Puntos ------------------------------------------------------------------------------------------------------------
create table if not exists public.loyalty_settings (
  company_id uuid primary key references public.companies(id),
  active boolean not null default false,
  pesos_per_point numeric(14,2) not null default 1000 check (pesos_per_point > 0),
  point_value numeric(14,2) not null default 10 check (point_value > 0),
  min_redeem integer not null default 100 check (min_redeem >= 0),
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

create table if not exists public.loyalty_moves (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  customer_id uuid not null references public.customers(id),
  sale_id uuid references public.pos_sales(id),
  kind text not null check (kind in ('earn', 'redeem', 'adjust')),
  points integer not null check (points <> 0),
  amount numeric(14,2) not null default 0,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create unique index if not exists loyalty_moves_one_earn_per_sale on public.loyalty_moves (sale_id) where kind = 'earn';
create unique index if not exists loyalty_moves_one_redeem_per_sale on public.loyalty_moves (sale_id) where kind = 'redeem';
create index if not exists loyalty_moves_customer on public.loyalty_moves (company_id, customer_id, created_at desc);

alter table public.loyalty_settings enable row level security;
alter table public.loyalty_moves enable row level security;
revoke all on public.loyalty_settings, public.loyalty_moves from anon, authenticated;
grant select on public.loyalty_settings, public.loyalty_moves to authenticated;
drop policy if exists loyalty_settings_company_read on public.loyalty_settings;
create policy loyalty_settings_company_read on public.loyalty_settings for select to authenticated using (company_id = public.current_company_id());
drop policy if exists loyalty_moves_company_read on public.loyalty_moves;
create policy loyalty_moves_company_read on public.loyalty_moves for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.loyalty_settings;
create trigger zz_accountant_readonly before insert or update or delete on public.loyalty_settings for each statement execute function public.accountant_readonly_guard();
drop trigger if exists zz_accountant_readonly on public.loyalty_moves;
create trigger zz_accountant_readonly before insert or update or delete on public.loyalty_moves for each statement execute function public.accountant_readonly_guard();

create or replace function public.save_loyalty_settings(p_active boolean, p_pesos_per_point numeric, p_point_value numeric, p_min_redeem integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if coalesce(p_pesos_per_point, 0) <= 0 or coalesce(p_point_value, 0) <= 0 then raise exception 'Los valores tienen que ser mayores que cero'; end if;
  insert into public.loyalty_settings (company_id, active, pesos_per_point, point_value, min_redeem, updated_by)
  values (v_company, coalesce(p_active, false), p_pesos_per_point, p_point_value, greatest(coalesce(p_min_redeem, 0), 0), auth.uid())
  on conflict (company_id) do update set active = excluded.active, pesos_per_point = excluded.pesos_per_point, point_value = excluded.point_value,
    min_redeem = excluded.min_redeem, updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, auth.uid(), 'loyalty.settings', 'company', v_company::text,
          jsonb_build_object('active', p_active, 'pesos_per_point', p_pesos_per_point, 'point_value', p_point_value, 'min_redeem', p_min_redeem));
end;
$$;
revoke all on function public.save_loyalty_settings(boolean, numeric, numeric, integer) from public, anon;
grant execute on function public.save_loyalty_settings(boolean, numeric, numeric, integer) to authenticated;

create or replace function public.loyalty_balance(p_customer_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(points), 0)::integer from public.loyalty_moves
  where company_id = public.current_company_id() and customer_id = p_customer_id;
$$;
revoke all on function public.loyalty_balance(uuid) from public, anon;
grant execute on function public.loyalty_balance(uuid) to authenticated;

-- Después de cobrar: canjea los puntos usados (si hubo) y suma los de la venta. Una sola vez por venta (reintentos
-- sin señal no duplican). Los puntos ganados salen del total real de la venta: floor(total / pesos por punto).
create or replace function public.loyalty_apply(p_sale_id uuid, p_customer_id uuid, p_redeem_points integer default 0)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid;
  v_sale public.pos_sales%rowtype;
  v_set public.loyalty_settings%rowtype;
  v_balance integer;
  v_earn integer;
  v_redeem integer := greatest(coalesce(p_redeem_points, 0), 0);
begin
  select company_id into v_company from public.profiles where id = v_user and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  select * into v_set from public.loyalty_settings where company_id = v_company;
  if v_set.company_id is null or not v_set.active then raise exception 'El programa de puntos no está prendido'; end if;
  select * into v_sale from public.pos_sales where id = p_sale_id and company_id = v_company;
  if v_sale.id is null then raise exception 'Venta inválida'; end if;
  if v_sale.voided_at is not null then raise exception 'La venta está anulada'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id and company_id = v_company and active) then raise exception 'Cliente inválido'; end if;

  -- Reintento: ya está aplicado.
  if exists (select 1 from public.loyalty_moves where sale_id = p_sale_id and kind = 'earn') then
    return jsonb_build_object('repeated', true, 'balance', public.loyalty_balance(p_customer_id));
  end if;

  perform pg_advisory_xact_lock(hashtext('loyalty:' || p_customer_id::text));
  if v_redeem > 0 then
    select coalesce(sum(points), 0) into v_balance from public.loyalty_moves where customer_id = p_customer_id;
    if v_redeem > v_balance then raise exception 'El cliente tiene % puntos, no alcanza para canjear %', v_balance, v_redeem; end if;
    if v_redeem < v_set.min_redeem then raise exception 'Se canjean desde % puntos', v_set.min_redeem; end if;
    -- El descuento ya va en la venta: no puede ser más de lo que vale el canje.
    if v_sale.discount_amount + 0.5 < v_redeem * v_set.point_value then
      raise exception 'La venta no tiene el descuento de los puntos canjeados';
    end if;
    insert into public.loyalty_moves (company_id, customer_id, sale_id, kind, points, amount, created_by)
    values (v_company, p_customer_id, p_sale_id, 'redeem', -v_redeem, v_redeem * v_set.point_value, v_user);
  end if;

  v_earn := floor(v_sale.total / v_set.pesos_per_point)::integer;
  if v_earn > 0 then
    insert into public.loyalty_moves (company_id, customer_id, sale_id, kind, points, amount, created_by)
    values (v_company, p_customer_id, p_sale_id, 'earn', v_earn, v_sale.total, v_user);
  end if;
  return jsonb_build_object('earned', v_earn, 'redeemed', v_redeem, 'balance', public.loyalty_balance(p_customer_id));
end;
$$;
revoke all on function public.loyalty_apply(uuid, uuid, integer) from public, anon;
grant execute on function public.loyalty_apply(uuid, uuid, integer) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('258_super_puntos_reportes') on conflict do nothing;
