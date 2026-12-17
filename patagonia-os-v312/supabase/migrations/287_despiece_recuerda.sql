-- 287: Despiece que recuerda (Etapa 0 del despiece, 2026-12-05).
--
-- Por qué: en prod, en 45 días, 36 negocios despostaron ~220 reses y el 80 % de los cortes quedó estimado.
-- Muchos cortes salían sin producto (Carnes Patagonia 215 de 296, GRANJAVIER 117 de 117): no sumaban stock,
-- aunque en Stock había un producto que se llamaba igual. Y lo que el carnicero elegía en una res no quedaba
-- para la próxima (mercadito isabel: "tengo que volver a cargar todos los productos de vuelta").
--
-- 1. carcass_cut_product: el producto de un corte = el de sus cortes de siempre con ese nombre, o el único
--    producto activo de Stock que se llama igual (misma normalización que carcass_norm).
-- 2. carcass_fill_from_template: usa (1) cuando el corte no trae producto. Si la empresa no tiene cortes de
--    siempre de ese animal, reparte con su último despiece de verdad (hasta 3), de cualquier peso, en
--    proporción (una carga de 3 medias se reparte con la media que pesaron).
-- 3. fill_carcass_batch: los típicos de fábrica solo si no hay ni cortes de siempre ni un despiece de verdad.
--    Si no reparte nada, dice por qué (cortes de siempre que pasan del 100 %, con los repetidos).
-- 4. save_carcass_cut: el producto elegido en un corte queda en los cortes de siempre de ese animal.
-- 5. save_carcass_batch_as_templates: "Usar esta res como mis cortes de siempre".

create or replace function public.carcass_cut_product(p_company_id uuid, p_type_key text, p_cut_name text)
returns uuid
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (select ct.product_id
     from public.carcass_cut_templates ct
     join public.products p on p.id = ct.product_id and p.company_id = p_company_id
     where ct.company_id = p_company_id
       and public.carcass_type_key(ct.animal_type) = p_type_key
       and public.carcass_norm(ct.cut_name) = public.carcass_norm(p_cut_name)
     order by ct.sort_order, ct.created_at
     limit 1),
    (select min(p.id::text)::uuid
     from public.products p
     where p.company_id = p_company_id and p.active
       and public.carcass_norm(p.name) = public.carcass_norm(p_cut_name)
     having count(*) = 1)
  );
$fn$;

revoke all on function public.carcass_cut_product(uuid, text, text) from public, anon, authenticated;

-- Reparte con despieces de verdad (lista de reses), en proporción a lo que pesa esta. Devuelve cuántos cortes.
create or replace function public.carcass_fill_learned(p_batch_id uuid, p_user_id uuid, p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_batch public.carcass_batches%rowtype;
  v_key text;
  v_total numeric;
  t record;
  v_weight numeric;
  v_product uuid;
  v_price numeric;
  v_cut_id uuid;
  v_movement_id uuid;
  v_count int := 0;
begin
  select * into v_batch from public.carcass_batches where id = p_batch_id;
  v_key := public.carcass_type_key(v_batch.animal_type);
  select coalesce(sum(total_weight), 0) into v_total from public.carcass_batches where id = any(p_ids);
  if v_total <= 0 then return 0; end if;

  for t in
    select x.cut_name, x.pct, p.id as product_id, x.last_price
    from (
      select (array_agg(trim(c.cut_name) order by b.batch_date desc, b.created_at desc))[1] as cut_name,
             sum(c.weight) / v_total * 100 as pct,
             (array_agg(c.product_id order by b.batch_date desc, b.created_at desc) filter (where c.product_id is not null))[1] as product_id,
             (array_agg(c.unit_price order by b.batch_date desc, b.created_at desc) filter (where c.unit_price > 0))[1] as last_price,
             sum(c.weight) as total_kg
      from public.carcass_cuts c
      join public.carcass_batches b on b.id = c.batch_id
      where c.batch_id = any(p_ids)
      group by public.carcass_norm(c.cut_name)
      having max(c.unit_price) > 0
    ) x
    left join public.products p on p.id = x.product_id and p.company_id = v_batch.company_id
    order by x.total_kg desc
  loop
    v_weight := round(v_batch.total_weight * (t.pct / 100), 3);
    continue when v_weight <= 0;
    v_product := coalesce(t.product_id, public.carcass_cut_product(v_batch.company_id, v_key, t.cut_name));
    v_price := null;
    if v_product is not null then
      select price_retail into v_price from public.products where id = v_product;
    end if;
    v_price := coalesce(v_price, t.last_price, 0);
    v_cut_id := gen_random_uuid();
    v_movement_id := null;
    if v_product is not null then
      insert into public.inventory_movements (
        company_id, branch_id, product_id, movement_type, quantity, reference_type, reference_id, reason, created_by
      ) values (
        v_batch.company_id, v_batch.branch_id, v_product, 'despiece', v_weight,
        'carcass_cut', v_cut_id, 'Despiece · ' || t.cut_name, p_user_id
      )
      returning id into v_movement_id;
    end if;
    insert into public.carcass_cuts (id, batch_id, cut_name, product_id, weight, unit_price, line_total, inventory_movement_id, from_template)
    values (v_cut_id, p_batch_id, t.cut_name, v_product, v_weight, v_price, round(v_weight * v_price, 2), v_movement_id, true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$fn$;

revoke all on function public.carcass_fill_learned(uuid, uuid, uuid[]) from public, anon, authenticated;

-- Reses "pesadas de verdad" del mismo animal (todos los cortes corregidos y cortes >= 50 % del peso).
create or replace function public.carcass_real_batches(p_batch_id uuid, p_similar boolean, p_limit int)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(array_agg(s.id), '{}')
  from (
    select b.id
    from public.carcass_batches b
    join public.carcass_batches me on me.id = p_batch_id
    where b.company_id = me.company_id
      and b.id <> me.id
      and public.carcass_type_key(b.animal_type) = public.carcass_type_key(me.animal_type)
      and (not p_similar or b.total_weight between me.total_weight * 0.88 and me.total_weight * 1.12)
      and exists (select 1 from public.carcass_cuts c where c.batch_id = b.id)
      and not exists (select 1 from public.carcass_cuts c where c.batch_id = b.id and c.from_template)
      and (select sum(c.weight) from public.carcass_cuts c where c.batch_id = b.id) >= b.total_weight * 0.5
    order by b.batch_date desc, b.created_at desc
    limit p_limit
  ) s;
$fn$;

revoke all on function public.carcass_real_batches(uuid, boolean, int) from public, anon, authenticated;

create or replace function public.carcass_fill_from_template(p_batch_id uuid, p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_batch public.carcass_batches%rowtype;
  v_key text;
  v_sum numeric;
  t record;
  v_weight numeric;
  v_product uuid;
  v_price numeric;
  v_cut_id uuid;
  v_movement_id uuid;
  v_count int := 0;
  v_ids uuid[];
  v_any boolean := false;
begin
  select * into v_batch from public.carcass_batches where id = p_batch_id;
  if v_batch.id is null or v_batch.total_weight <= 0 then return 0; end if;
  if exists (select 1 from public.carcass_cuts where batch_id = p_batch_id) then return 0; end if;
  v_key := public.carcass_type_key(v_batch.animal_type);

  -- 1. Promedio de 2 o más pesadas de peso parecido (como en la 163).
  v_ids := public.carcass_real_batches(p_batch_id, true, 8);
  if coalesce(array_length(v_ids, 1), 0) >= 2 then
    v_count := public.carcass_fill_learned(p_batch_id, p_user_id, v_ids);
  end if;

  if v_count = 0 then
    select coalesce(sum(yield_percent), 0) into v_sum
    from public.carcass_cut_templates
    where company_id = v_batch.company_id and public.carcass_type_key(animal_type) = v_key;

    if v_sum > 100 then
      return 0; -- fill_carcass_batch explica por qué
    elsif v_sum > 0 then
      -- 2. Cortes de siempre.
      for t in
        select ct.cut_name, ct.yield_percent, ct.product_id
        from public.carcass_cut_templates ct
        where ct.company_id = v_batch.company_id and public.carcass_type_key(ct.animal_type) = v_key
        order by ct.sort_order, ct.created_at
      loop
        v_weight := round(v_batch.total_weight * (t.yield_percent / 100), 3);
        continue when v_weight <= 0;
        v_product := null;
        v_price := null;
        if t.product_id is not null then
          select id, price_retail into v_product, v_price from public.products where id = t.product_id and company_id = v_batch.company_id;
        end if;
        if v_product is null then
          v_product := public.carcass_cut_product(v_batch.company_id, v_key, t.cut_name);
          if v_product is not null then
            select price_retail into v_price from public.products where id = v_product;
          end if;
        end if;
        if v_price is null then v_product := null; end if;
        v_cut_id := gen_random_uuid();
        v_movement_id := null;
        if v_product is not null then
          insert into public.inventory_movements (
            company_id, branch_id, product_id, movement_type, quantity, reference_type, reference_id, reason, created_by
          ) values (
            v_batch.company_id, v_batch.branch_id, v_product, 'despiece', v_weight,
            'carcass_cut', v_cut_id, 'Despiece · ' || trim(t.cut_name), p_user_id
          )
          returning id into v_movement_id;
        end if;
        insert into public.carcass_cuts (id, batch_id, cut_name, product_id, weight, unit_price, line_total, inventory_movement_id, from_template)
        values (v_cut_id, p_batch_id, trim(t.cut_name), v_product, v_weight,
                coalesce(v_price, 0), round(v_weight * coalesce(v_price, 0), 2), v_movement_id, true);
        v_count := v_count + 1;
      end loop;
      if v_count > 0 then
        update public.carcass_batches set fill_source = jsonb_build_object('kind', 'template') where id = p_batch_id;
      end if;
      return v_count;
    else
      -- 3. Sin cortes de siempre: su último despiece de verdad, de cualquier peso.
      v_ids := public.carcass_real_batches(p_batch_id, false, 3);
      if coalesce(array_length(v_ids, 1), 0) >= 1 then
        v_count := public.carcass_fill_learned(p_batch_id, p_user_id, v_ids);
        v_any := true;
      end if;
    end if;
  end if;

  if v_count > 0 then
    update public.carcass_batches
    set fill_source = jsonb_build_object(
          'kind', 'learned', 'batches', array_length(v_ids, 1), 'any', v_any,
          'min', (select min(total_weight) from public.carcass_batches where id = any(v_ids)),
          'max', (select max(total_weight) from public.carcass_batches where id = any(v_ids)))
    where id = p_batch_id;
  end if;
  return v_count;
end;
$fn$;

revoke all on function public.carcass_fill_from_template(uuid, uuid) from public, anon, authenticated;

create or replace function public.fill_carcass_batch(p_batch_id uuid, p_use_defaults boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_batch public.carcass_batches%rowtype;
  v_cuts int;
  v_sum numeric;
  v_problem jsonb;
begin
  perform public.require_plan('estandar');
  v_batch := public.carcass_caller_batch(p_batch_id);
  if exists (select 1 from public.carcass_cuts where batch_id = p_batch_id) then
    raise exception 'Esta res ya tiene cortes.';
  end if;
  v_cuts := public.carcass_fill_from_template(p_batch_id, auth.uid());
  -- Los típicos de fábrica, solo si no tiene cortes de siempre ni un despiece de verdad de ese animal.
  if v_cuts = 0 and p_use_defaults then
    if public.carcass_ensure_default_templates(v_batch.company_id, v_batch.animal_type) > 0 then
      v_cuts := public.carcass_fill_from_template(p_batch_id, auth.uid());
    end if;
  end if;

  if v_cuts = 0 then
    select coalesce(sum(yield_percent), 0) into v_sum
    from public.carcass_cut_templates
    where company_id = v_batch.company_id and public.carcass_type_key(animal_type) = public.carcass_type_key(v_batch.animal_type);
    if v_sum > 100 then
      v_problem := jsonb_build_object(
        'kind', 'over', 'pct', v_sum,
        'repeated', coalesce((
          select jsonb_agg(n order by n)
          from (
            select min(trim(cut_name)) as n
            from public.carcass_cut_templates
            where company_id = v_batch.company_id
              and public.carcass_type_key(animal_type) = public.carcass_type_key(v_batch.animal_type)
            group by public.carcass_norm(cut_name)
            having count(*) > 1
          ) r), '[]'::jsonb));
    end if;
  end if;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_batch.company_id, v_batch.branch_id, auth.uid(), 'carcass.fill', 'carcass_batch', p_batch_id::text,
          jsonb_build_object('cuts', v_cuts) || case when v_problem is null then '{}'::jsonb else jsonb_build_object('problem', v_problem) end);
  return jsonb_build_object('cuts', v_cuts, 'source', (select fill_source from public.carcass_batches where id = p_batch_id), 'problem', v_problem);
end;
$fn$;

revoke all on function public.fill_carcass_batch(uuid, boolean) from public, anon;
grant execute on function public.fill_carcass_batch(uuid, boolean) to authenticated;

-- Igual que la versión viva de prod (089 + require_plan), más: el producto elegido queda en los cortes de siempre.
create or replace function public.save_carcass_cut(p_cut_id uuid, p_batch_id uuid, p_cut_name text, p_product_id uuid, p_weight numeric, p_unit_price numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_branch_id uuid;
  v_animal_type text;
  v_total_weight numeric;
  v_other_cuts_weight numeric;
  v_id uuid;
  v_line_total numeric(14,2);
  v_old_movement_id uuid;
  v_new_movement_id uuid;
begin
  perform public.require_plan('estandar');
  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id
  from public.profiles
  where id = v_user_id and active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  if p_cut_name is null or length(trim(p_cut_name)) = 0 then
    raise exception 'El nombre del corte es obligatorio';
  end if;

  if p_weight is null or p_weight <= 0 then
    raise exception 'El peso debe ser mayor que cero';
  end if;

  if p_unit_price is null or p_unit_price < 0 then
    raise exception 'El precio no puede ser negativo';
  end if;

  select branch_id, total_weight, animal_type into v_branch_id, v_total_weight, v_animal_type
  from public.carcass_batches
  where id = p_batch_id and company_id = v_company_id;

  if v_branch_id is null then
    raise exception 'Res inválida';
  end if;

  select coalesce(sum(weight), 0) into v_other_cuts_weight
  from public.carcass_cuts
  where batch_id = p_batch_id and id is distinct from p_cut_id;

  if v_other_cuts_weight + p_weight > v_total_weight then
    raise exception 'Los cortes suman % kg, más que el peso de la res (% kg)', round(v_other_cuts_weight + p_weight, 3), v_total_weight;
  end if;

  if p_product_id is not null and not exists (
    select 1 from public.products where id = p_product_id and company_id = v_company_id
  ) then
    raise exception 'Producto inválido';
  end if;

  v_line_total := round(p_weight * p_unit_price, 2);

  if p_cut_id is not null then
    select inventory_movement_id into v_old_movement_id
    from public.carcass_cuts
    where id = p_cut_id and batch_id = p_batch_id;

    if v_old_movement_id is not null then
      update public.carcass_cuts set inventory_movement_id = null where id = p_cut_id;
      delete from public.inventory_movements where id = v_old_movement_id;
    end if;

    v_new_movement_id := null;
    if p_product_id is not null then
      insert into public.inventory_movements (
        company_id, branch_id, product_id, movement_type, quantity,
        reference_type, reference_id, reason, created_by
      ) values (
        v_company_id, v_branch_id, p_product_id, 'despiece', p_weight,
        'carcass_cut', p_cut_id, 'Despiece · ' || trim(p_cut_name), v_user_id
      )
      returning id into v_new_movement_id;
    end if;

    update public.carcass_cuts
    set cut_name = trim(p_cut_name), product_id = p_product_id, weight = p_weight,
        unit_price = p_unit_price, line_total = v_line_total, inventory_movement_id = v_new_movement_id
    where id = p_cut_id and batch_id = p_batch_id
    returning id into v_id;

    if v_id is null then
      raise exception 'Corte inválido';
    end if;
  else
    v_id := gen_random_uuid();

    if p_product_id is not null then
      insert into public.inventory_movements (
        company_id, branch_id, product_id, movement_type, quantity,
        reference_type, reference_id, reason, created_by
      ) values (
        v_company_id, v_branch_id, p_product_id, 'despiece', p_weight,
        'carcass_cut', v_id, 'Despiece · ' || trim(p_cut_name), v_user_id
      )
      returning id into v_new_movement_id;
    end if;

    insert into public.carcass_cuts (id, batch_id, cut_name, product_id, weight, unit_price, line_total, inventory_movement_id)
    values (v_id, p_batch_id, trim(p_cut_name), p_product_id, p_weight, p_unit_price, v_line_total, v_new_movement_id);
  end if;

  -- 287: el producto que eligió para este corte queda en sus cortes de siempre (la próxima ya sale con él).
  if p_product_id is not null then
    update public.carcass_cut_templates
    set product_id = p_product_id
    where company_id = v_company_id
      and public.carcass_type_key(animal_type) = public.carcass_type_key(v_animal_type)
      and public.carcass_norm(cut_name) = public.carcass_norm(p_cut_name)
      and product_id is distinct from p_product_id;
  end if;

  return jsonb_build_object('id', v_id, 'line_total', v_line_total);
end;
$fn$;

revoke all on function public.save_carcass_cut(uuid, uuid, text, uuid, numeric, numeric) from public, anon;
grant execute on function public.save_carcass_cut(uuid, uuid, text, uuid, numeric, numeric) to authenticated;

-- "Usar esta res como mis cortes de siempre": reemplaza los cortes de siempre de ese animal por los de esta res,
-- en % de lo que pesó. Cortes con el mismo nombre se juntan.
create or replace function public.save_carcass_batch_as_templates(p_batch_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_batch public.carcass_batches%rowtype;
  v_key text;
  v_count int;
begin
  perform public.require_plan('estandar');
  v_batch := public.carcass_caller_batch(p_batch_id);
  if v_batch.total_weight <= 0 then raise exception 'La res no tiene peso.'; end if;
  if not exists (select 1 from public.carcass_cuts where batch_id = p_batch_id) then
    raise exception 'Esta res no tiene cortes.';
  end if;
  v_key := public.carcass_type_key(v_batch.animal_type);

  delete from public.carcass_cut_templates
  where company_id = v_batch.company_id and public.carcass_type_key(animal_type) = v_key;

  insert into public.carcass_cut_templates (company_id, animal_type, cut_name, yield_percent, product_id, sort_order)
  select v_batch.company_id, trim(v_batch.animal_type), x.cut_name, x.pct, x.product_id,
         row_number() over (order by x.kg desc)
  from (
    select (array_agg(trim(c.cut_name) order by c.weight desc))[1] as cut_name,
           sum(c.weight) as kg,
           greatest(0.01, trunc(sum(c.weight) / v_batch.total_weight * 100, 2)) as pct,
           (array_agg(c.product_id order by c.weight desc) filter (where c.product_id is not null))[1] as product_id
    from public.carcass_cuts c
    where c.batch_id = p_batch_id
    group by public.carcass_norm(c.cut_name)
  ) x;
  get diagnostics v_count = row_count;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_batch.company_id, v_batch.branch_id, auth.uid(), 'carcass.templates_from_batch', 'carcass_batch', p_batch_id::text,
          jsonb_build_object('templates', v_count, 'animal_type', v_batch.animal_type));
  return v_count;
end;
$fn$;

revoke all on function public.save_carcass_batch_as_templates(uuid) from public, anon;
grant execute on function public.save_carcass_batch_as_templates(uuid) to authenticated;

insert into public.schema_migrations (version) values ('287_despiece_recuerda') on conflict do nothing;
