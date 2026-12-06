-- 290: Despiece, Etapa 4: "¿Dónde está la carne?" (2026-12-06). Faltantes por corte: lo que entró del despiece,
-- lo que se vendió, lo que se tiró y lo que faltó al contar, en el local elegido.
--
-- carcass_cut_control(p_branch_id, p_type_key, p_days) devuelve una fila por producto de los cortes de ese animal
-- (los de Mi despiece y los que salieron de una res de ese animal en el período), con los kilos de los últimos
-- p_days días separados por tipo de movimiento:
--   carcass   lo que entró del despiece ('despiece')
--   other_in  otras entradas: compras, ingresos, transferencias que llegaron, recetas que lo producen (y sus anulaciones)
--   sold      lo vendido (caja y cuenta corriente, menos anulaciones), en positivo
--   wasted    decomisos (menos anulados), en positivo
--   other_out transferencias a otro local, recetas que lo usan, vales de mercadería, en positivo
--   missing   lo que faltó al contar o corregir a mano (ajustes negativos), en positivo
--   extra     lo que sobró al contar o corregir (ajustes positivos)
--   stock     lo que hay hoy según el sistema (todos los movimientos, no solo los del período)
--   last_count fecha del último ajuste o conteo de ese producto
-- No cuentan los ajustes de soporte (reinicios) ni los de enlace de stock: no son carne que faltó.
-- Costo: solo para el dueño y el administrador (regla de la 288); para el resto sale null.
-- Para contar se usa adjust_stock_counts (256), que ya existe: deja el ajuste y su auditoría.

create or replace function public.carcass_cut_control(p_branch_id uuid, p_type_key text, p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_company uuid;
  v_role text;
  v_since timestamptz;
  v_out jsonb;
begin
  perform public.require_plan('estandar');
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager', 'production', 'readonly') then raise exception 'No autorizado'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company) then raise exception 'Sucursal inválida'; end if;
  if v_role not in ('owner', 'admin') and not public.my_branch_allowed(p_branch_id) then raise exception 'Solo los cortes de tu sucursal'; end if;
  if p_days is null or p_days < 1 or p_days > 400 then raise exception 'Elegí un período de hasta un año'; end if;
  v_since := now() - make_interval(days => p_days);

  with prods as (
    select t.product_id
    from public.carcass_cut_templates t
    where t.company_id = v_company and t.product_id is not null and public.carcass_type_key(t.animal_type) = p_type_key
    union
    select c.product_id
    from public.carcass_cuts c
    join public.carcass_batches b on b.id = c.batch_id
    where b.company_id = v_company and b.branch_id = p_branch_id and c.product_id is not null
      and public.carcass_type_key(b.animal_type) = p_type_key and b.batch_date >= (v_since::date)
  ),
  mv as (
    select m.product_id,
      sum(m.quantity) as stock,
      sum(m.quantity) filter (where m.created_at >= v_since and m.movement_type = 'despiece') as carcass,
      sum(m.quantity) filter (where m.created_at >= v_since and m.movement_type in
        ('purchase', 'purchase_void', 'purchase_adjustment', 'ingreso', 'ingreso_anulado', 'transfer_in', 'recipe_output', 'recipe_output_void')) as other_in,
      -sum(m.quantity) filter (where m.created_at >= v_since and m.movement_type in
        ('sale', 'sale_void', 'venta_cuenta_corriente', 'customer_charge_void')) as sold,
      -sum(m.quantity) filter (where m.created_at >= v_since and m.movement_type in ('waste', 'waste_void')) as wasted,
      -sum(m.quantity) filter (where m.created_at >= v_since and m.movement_type in
        ('transfer_out', 'recipe_use', 'recipe_use_void', 'vale_mercaderia')) as other_out,
      -sum(m.quantity) filter (where m.created_at >= v_since and m.movement_type = 'adjustment' and m.quantity < 0
        and coalesce(m.reference_type, '') not in ('support_reset', 'stock_source_link')) as missing,
      sum(m.quantity) filter (where m.created_at >= v_since and m.movement_type = 'adjustment' and m.quantity > 0
        and coalesce(m.reference_type, '') not in ('support_reset', 'stock_source_link')) as extra,
      max(m.created_at) filter (where m.movement_type = 'adjustment'
        and coalesce(m.reference_type, '') not in ('support_reset', 'stock_source_link')) as last_count
    from public.inventory_movements m
    where m.company_id = v_company and m.branch_id = p_branch_id and m.product_id in (select product_id from prods)
    group by m.product_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'product_id', p.id,
      'name', p.name,
      'unit', p.unit,
      'price', coalesce(p.price_retail, 0),
      'cost', case when v_role in ('owner', 'admin') then coalesce(p.cost, 0) end,
      'stock', round(coalesce(mv.stock, 0), 3),
      'carcass', round(coalesce(mv.carcass, 0), 3),
      'other_in', round(coalesce(mv.other_in, 0), 3),
      'sold', round(coalesce(mv.sold, 0), 3),
      'wasted', round(coalesce(mv.wasted, 0), 3),
      'other_out', round(coalesce(mv.other_out, 0), 3),
      'missing', round(coalesce(mv.missing, 0), 3),
      'extra', round(coalesce(mv.extra, 0), 3),
      'last_count', mv.last_count
    ) order by coalesce(mv.carcass, 0) desc, p.name), '[]'::jsonb)
  into v_out
  from prods
  join public.products p on p.id = prods.product_id and p.company_id = v_company
  left join mv on mv.product_id = p.id;

  return v_out;
end;
$fn$;

revoke all on function public.carcass_cut_control(uuid, text, integer) from public, anon;
grant execute on function public.carcass_cut_control(uuid, text, integer) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('290_despiece_control_cortes') on conflict do nothing;
