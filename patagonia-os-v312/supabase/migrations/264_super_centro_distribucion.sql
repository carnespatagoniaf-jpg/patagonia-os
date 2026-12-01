-- 264: Centro de distribución (Supermercado, pedido del dueño 01/12/2026). Encima de los envíos entre locales (190) y
-- del reparto de compras (192):
--
-- 1) Una sucursal se marca como centro de distribución (branches.is_distribution_center): es el origen por defecto de
--    la reposición y no aparece como destino.
-- 2) replenishment_data: en una consulta, por local y producto, stock, mínimo (el del local o el general), vendido en el
--    período y en los últimos 7 días, y lo que ya va en camino a ese local (pedido, preparando o en viaje); más el stock
--    del centro. La pantalla calcula cuánto mandar (y reparte proporcional si no alcanza).
-- 3) create_replenishment: arma de una vez un envío "preparando" por local (branch_transfer_save, igual que el reparto
--    de una compra) sin mandar más de lo que el centro tiene. Después cada envío sigue su camino de siempre
--    (despachar → recibir). Todo con plan Empresa (como los envíos).

alter table public.branches add column if not exists is_distribution_center boolean not null default false;

create or replace function public.set_distribution_center(p_branch_id uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
begin
  select * into c from public.transfers_caller();
  if c.role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  update public.branches set is_distribution_center = coalesce(p_on, false)
  where id = p_branch_id and company_id = c.company_id and active and not coalesce(is_vehicle, false);
  if not found then raise exception 'Sucursal inválida'; end if;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, p_branch_id, c.user_id, 'branch.distribution_center', 'branch', p_branch_id::text, jsonb_build_object('on', coalesce(p_on, false)));
end;
$$;
revoke all on function public.set_distribution_center(uuid, boolean) from public, anon;
grant execute on function public.set_distribution_center(uuid, boolean) to authenticated;

-- branch_id = p_from → la fila es el stock del centro (min/vendido/en camino en 0). Solo productos activos con algo
-- que decir (stock en el centro, mínimo, ventas o algo en camino), para no devolver catálogo × locales vacío.
create or replace function public.replenishment_data(p_from uuid, p_sales_days integer default 28)
returns table (branch_id uuid, product_id uuid, stock numeric, min_stock numeric, sold_qty numeric, sold_last7 numeric, incoming numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c record;
  v_from timestamptz;
  v_from7 timestamptz;
begin
  select * into c from public.transfers_caller();
  if c.role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o un encargado'; end if;
  if not public.transfers_branch_allowed(c.role, c.branch_id, p_from) then raise exception 'Solo desde tu local'; end if;
  if not exists (select 1 from public.branches b where b.id = p_from and b.company_id = c.company_id and b.active) then raise exception 'Sucursal inválida'; end if;
  if p_sales_days is null or p_sales_days < 7 or p_sales_days > 120 then raise exception 'Período de ventas: de 7 a 120 días'; end if;
  v_from := ((public.today_ar() - p_sales_days)::timestamp at time zone 'America/Argentina/Buenos_Aires');
  v_from7 := ((public.today_ar() - 7)::timestamp at time zone 'America/Argentina/Buenos_Aires');

  return query
  with dest as (
    select b.id from public.branches b
    where b.company_id = c.company_id and b.active and not coalesce(b.is_vehicle, false) and b.id <> p_from
  ),
  prods as (
    select p.id, p.min_stock from public.products p
    where p.company_id = c.company_id and p.active and p.branch_id is null and p.stock_source_id is null
  ),
  stock as (
    select cs.branch_id, cs.product_id, cs.quantity from public.current_stock cs
    where cs.company_id = c.company_id and (cs.branch_id = p_from or cs.branch_id in (select id from dest))
  ),
  sold as (
    select s.branch_id, si.product_id, sum(si.quantity) as qty, sum(si.quantity) filter (where s.created_at >= v_from7) as qty7
    from public.pos_sale_items si join public.pos_sales s on s.id = si.sale_id
    where s.company_id = c.company_id and s.voided_at is null and s.created_at >= v_from and s.branch_id in (select id from dest)
      and si.product_id is not null
    group by 1, 2
  ),
  incoming as (
    select t.to_branch_id as branch_id, it.product_id,
      sum(case when t.status = 'pedido' then coalesce(it.requested_qty, 0) else coalesce(it.sent_qty, it.requested_qty, 0) end) as qty
    from public.branch_transfers t join public.branch_transfer_items it on it.transfer_id = t.id
    where t.company_id = c.company_id and t.status in ('pedido', 'preparando', 'en_viaje') and t.to_branch_id in (select id from dest)
    group by 1, 2
  ),
  mins as (
    select m.branch_id, m.product_id, m.min_stock from public.branch_min_stock m
    where m.company_id = c.company_id and m.branch_id in (select id from dest)
  ),
  grid as (
    select d.id as branch_id, p.id as product_id, p.min_stock as general_min from dest d cross join prods p
  )
  select g.branch_id, g.product_id,
    coalesce(st.quantity, 0)::numeric, coalesce(mi.min_stock, g.general_min, 0)::numeric,
    coalesce(so.qty, 0)::numeric, coalesce(so.qty7, 0)::numeric, coalesce(inc.qty, 0)::numeric
  from grid g
  left join stock st on st.branch_id = g.branch_id and st.product_id = g.product_id
  left join sold so on so.branch_id = g.branch_id and so.product_id = g.product_id
  left join incoming inc on inc.branch_id = g.branch_id and inc.product_id = g.product_id
  left join mins mi on mi.branch_id = g.branch_id and mi.product_id = g.product_id
  where coalesce(mi.min_stock, g.general_min, 0) > 0 or so.qty is not null or inc.qty is not null
  union all
  select p_from, st.product_id, st.quantity::numeric, 0::numeric, 0::numeric, 0::numeric, 0::numeric
  from stock st join prods p on p.id = st.product_id
  where st.branch_id = p_from and st.quantity > 0;
end;
$$;
revoke all on function public.replenishment_data(uuid, integer) from public, anon;
grant execute on function public.replenishment_data(uuid, integer) to authenticated;

-- p_plan: [{branch_id, items: [{product_id, quantity}]}]. Un envío "preparando" por local. Devuelve cuántos armó.
create or replace function public.create_replenishment(p_from uuid, p_plan jsonb, p_notes text default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_entry jsonb;
  v_branch uuid;
  v_items jsonb;
  v_count integer := 0;
  v_over record;
  v_notes text := left(coalesce(nullif(btrim(coalesce(p_notes, '')), ''), 'Reposición desde el centro de distribución'), 300);
begin
  select * into c from public.transfers_caller();
  if c.role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o un encargado'; end if;
  if p_plan is null or jsonb_typeof(p_plan) <> 'array' or jsonb_array_length(p_plan) = 0 then raise exception 'No hay nada para mandar'; end if;
  if (select count(*) from jsonb_array_elements(p_plan) e, jsonb_array_elements(coalesce(e->'items', '[]'))) > 20000 then
    raise exception 'Demasiados renglones de una vez';
  end if;
  perform pg_advisory_xact_lock(hashtext('replenishment:' || p_from::text));

  -- No se manda más de lo que el centro tiene (menos lo que ya está preparando para otros envíos).
  select x.product_id, p.name, x.total, coalesce(st.quantity, 0) - coalesce(prep.qty, 0) as available into v_over
  from (
    select (i->>'product_id')::uuid as product_id, sum(nullif(i->>'quantity', '')::numeric) as total
    from jsonb_array_elements(p_plan) e, jsonb_array_elements(coalesce(e->'items', '[]')) i
    group by 1
  ) x
  join public.products p on p.id = x.product_id and p.company_id = c.company_id
  left join public.current_stock st on st.company_id = c.company_id and st.branch_id = p_from and st.product_id = x.product_id
  left join (
    select it.product_id, sum(coalesce(it.sent_qty, 0)) as qty
    from public.branch_transfers t join public.branch_transfer_items it on it.transfer_id = t.id
    where t.company_id = c.company_id and t.from_branch_id = p_from and t.status = 'preparando' group by 1
  ) prep on prep.product_id = x.product_id
  where x.total > coalesce(st.quantity, 0) - coalesce(prep.qty, 0) + 0.0005
  limit 1;
  if v_over.product_id is not null then
    raise exception 'De % el centro tiene % libres y querés mandar %', v_over.name, greatest(v_over.available, 0), v_over.total;
  end if;

  for v_entry in select * from jsonb_array_elements(p_plan) loop
    v_branch := nullif(v_entry->>'branch_id', '')::uuid;
    if v_branch is null or v_branch = p_from then raise exception 'Local de destino inválido'; end if;
    select coalesce(jsonb_agg(i), '[]'::jsonb) into v_items
    from jsonb_array_elements(coalesce(v_entry->'items', '[]')) i where coalesce(nullif(i->>'quantity', '')::numeric, 0) > 0;
    if jsonb_array_length(v_items) = 0 then continue; end if;
    perform public.branch_transfer_save(c.company_id, c.user_id, c.role, c.branch_id, null, p_from, v_branch, v_items, null, null, v_notes);
    v_count := v_count + 1;
  end loop;
  if v_count = 0 then raise exception 'No hay nada para mandar'; end if;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, p_from, c.user_id, 'branch_transfer.replenishment', 'branch', p_from::text, jsonb_build_object('transfers', v_count));
  return v_count;
end;
$$;
revoke all on function public.create_replenishment(uuid, jsonb, text) from public, anon;
grant execute on function public.create_replenishment(uuid, jsonb, text) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('264_super_centro_distribucion') on conflict do nothing;
