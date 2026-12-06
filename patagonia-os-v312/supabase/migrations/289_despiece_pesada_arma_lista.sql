-- 289: La media pesada arma "Mi despiece" sola (2026-12-06, pedido del dueño: "con una media está bien y si el cliente
-- quiere hacer más, obvio que es mejor"; el cliente no tiene que volver a emparejar los cortes).
--
-- - Cada vez que una res queda PESADA de verdad (misma regla que 163: tiene cortes, ninguno como lo repartió el sistema y
--   suman al menos la mitad del peso), "Mi despiece" de ese animal se rearma con el promedio de las pesadas (las 8 más
--   nuevas): kilos de cada corte sumados ÷ kilos de las reses sumados. Con una sola media, es esa media.
-- - Pasa sola: con "Listo, la pesé" y al cargar, corregir o sacar a mano los cortes de una res que queda pesada.
--   Lo que reparte el sistema (from_template) nunca rearma nada.
-- - Nombre y producto salen de la pesada más nueva que tenga ese corte (el producto, de la más nueva que lo tenga):
--   el cliente no vuelve a elegir productos.
-- - Si por un error de carga los cortes pesan más que la res, los % se achican para que sumen 100.
-- - Al publicar se rearma una vez para los negocios que ya tienen alguna res pesada (muchos seguían con la lista de
--   fábrica: 71,4 %, o pasada del 100 %).

create or replace function public.carcass_rebuild_templates(p_company_id uuid, p_type_key text, p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_ids uuid[];
  v_total numeric;
  v_cut_total numeric;
  v_scale numeric := 1;
  v_label text;
  v_count int;
begin
  select coalesce(array_agg(s.id), '{}') into v_ids
  from (
    select b.id
    from public.carcass_batches b
    where b.company_id = p_company_id
      and public.carcass_type_key(b.animal_type) = p_type_key
      and b.total_weight > 0
      and exists (select 1 from public.carcass_cuts c where c.batch_id = b.id)
      and not exists (select 1 from public.carcass_cuts c where c.batch_id = b.id and c.from_template)
      and (select sum(c.weight) from public.carcass_cuts c where c.batch_id = b.id) >= b.total_weight * 0.5
    order by b.batch_date desc, b.created_at desc
    limit 8
  ) s;
  if cardinality(v_ids) = 0 then return 0; end if;

  select sum(total_weight) into v_total from public.carcass_batches where id = any(v_ids);
  select sum(weight) into v_cut_total from public.carcass_cuts where batch_id = any(v_ids);
  if v_cut_total > v_total then v_scale := v_total / v_cut_total; end if;

  select trim(b.animal_type) into v_label
  from public.carcass_batches b where b.id = any(v_ids)
  order by b.batch_date desc, b.created_at desc limit 1;

  delete from public.carcass_cut_templates
  where company_id = p_company_id and public.carcass_type_key(animal_type) = p_type_key;

  insert into public.carcass_cut_templates (company_id, animal_type, cut_name, yield_percent, product_id, sort_order)
  select p_company_id, v_label, x.cut_name, x.pct, x.product_id, row_number() over (order by x.kg desc)
  from (
    select (array_agg(trim(c.cut_name) order by b.batch_date desc, b.created_at desc, c.weight desc))[1] as cut_name,
           sum(c.weight) as kg,
           least(100, greatest(0.01, trunc(sum(c.weight) * v_scale / v_total * 100, 2))) as pct,
           (array_agg(c.product_id order by b.batch_date desc, b.created_at desc, c.weight desc)
              filter (where c.product_id is not null))[1] as product_id
    from public.carcass_cuts c
    join public.carcass_batches b on b.id = c.batch_id
    where c.batch_id = any(v_ids) and c.weight > 0
    group by public.carcass_norm(c.cut_name)
  ) x;
  get diagnostics v_count = row_count;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (p_company_id, null, p_user_id, 'carcass.templates_rebuilt', 'carcass_cut_templates', p_type_key,
          jsonb_build_object('templates', v_count, 'batches', cardinality(v_ids), 'animal_type', v_label));
  return v_count;
end;
$fn$;

revoke all on function public.carcass_rebuild_templates(uuid, text, uuid) from public, anon, authenticated;

-- Rearma para las reses tocadas que quedaron pesadas. Una vez por negocio y animal en cada sentencia.
create or replace function public.carcass_cuts_rebuild_templates()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  r record;
begin
  for r in
    select distinct b.company_id, public.carcass_type_key(b.animal_type) as type_key
    from (select batch_id from changed_rows where not from_template) t
    join public.carcass_batches b on b.id = t.batch_id
    where b.total_weight > 0
      and not exists (select 1 from public.carcass_cuts c where c.batch_id = b.id and c.from_template)
      and (select coalesce(sum(c.weight), 0) from public.carcass_cuts c where c.batch_id = b.id) >= b.total_weight * 0.5
  loop
    perform public.carcass_rebuild_templates(r.company_id, r.type_key, auth.uid());
  end loop;
  return null;
end;
$fn$;

revoke all on function public.carcass_cuts_rebuild_templates() from public, anon, authenticated;

drop trigger if exists carcass_cuts_rebuild_templates_ins on public.carcass_cuts;
drop trigger if exists carcass_cuts_rebuild_templates_upd on public.carcass_cuts;
drop trigger if exists carcass_cuts_rebuild_templates_del on public.carcass_cuts;
create trigger carcass_cuts_rebuild_templates_ins
  after insert on public.carcass_cuts
  referencing new table as changed_rows
  for each statement execute function public.carcass_cuts_rebuild_templates();
create trigger carcass_cuts_rebuild_templates_upd
  after update on public.carcass_cuts
  referencing new table as changed_rows
  for each statement execute function public.carcass_cuts_rebuild_templates();
-- Sacar un corte de una pesada también la recalcula (si se borra la res entera, la res ya no está y no hace nada).
create trigger carcass_cuts_rebuild_templates_del
  after delete on public.carcass_cuts
  referencing old table as changed_rows
  for each statement execute function public.carcass_cuts_rebuild_templates();

-- Una vez: los que ya tienen alguna res pesada.
do $$
declare r record;
begin
  for r in
    select distinct b.company_id, public.carcass_type_key(b.animal_type) as type_key
    from public.carcass_batches b
    where b.total_weight > 0
      and exists (select 1 from public.carcass_cuts c where c.batch_id = b.id)
      and not exists (select 1 from public.carcass_cuts c where c.batch_id = b.id and c.from_template)
      and (select sum(c.weight) from public.carcass_cuts c where c.batch_id = b.id) >= b.total_weight * 0.5
  loop
    perform public.carcass_rebuild_templates(r.company_id, r.type_key, null);
  end loop;
end;
$$;

insert into public.schema_migrations (version) values ('289_despiece_pesada_arma_lista') on conflict do nothing;
