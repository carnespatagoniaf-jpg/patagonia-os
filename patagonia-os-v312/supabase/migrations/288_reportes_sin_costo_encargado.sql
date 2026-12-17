-- Reportes: el encargado y el usuario de solo lectura no reciben costos (auditoría de Reportes, 2026-11-28).
--
-- sales_by_product devolvía el costo de lo vendido a owner, admin, manager y readonly. La pantalla Reportes
-- mostraba entonces la columna "Ganancia" y el margen a encargados, y cualquiera de ellos podía leer el costo
-- por la API aunque la pantalla no lo mostrara. Regla del dueño: solo el dueño y el administrador ven
-- ganancias, costos y acumulados.
--
-- Misma firma y mismas columnas: para manager y readonly, cost sale null y los contadores de costo
-- estimado/faltante salen 0. Es la definición viva de prod y staging al 2026-12-05 (iguales, con las
-- devoluciones de la 253) con solo esos tres cambios.

create or replace function public.sales_by_product(p_branch_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(product_id uuid, product_name text, product_code text, unit text, category_id uuid, category_name text, quantity numeric, amount numeric, lines bigint, cost numeric, estimated_cost_lines bigint, missing_cost_lines bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_company_id uuid;
  v_role text;
  v_sees_cost boolean;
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

  -- Solo el dueño y el administrador ven costos (288).
  v_sees_cost := v_role in ('owner', 'admin');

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
    sum(x.qty)::numeric, sum(x.amount)::numeric, sum(x.lines)::bigint,
    case when v_sees_cost then sum(x.cost)::numeric end,
    case when v_sees_cost then sum(x.est)::bigint else 0::bigint end,
    case when v_sees_cost then sum(x.missing)::bigint else 0::bigint end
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
$function$;

revoke all on function public.sales_by_product(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.sales_by_product(uuid, timestamptz, timestamptz) to authenticated;

insert into public.schema_migrations (version) values ('288_reportes_sin_costo_encargado') on conflict do nothing;
