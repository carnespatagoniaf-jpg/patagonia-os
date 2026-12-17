-- Pruebas de la migración 287 (Despiece que recuerda). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000287a1', 'Despiece 287', 9871, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000287a2', '00000000-0000-0000-0000-0000000287a1', 'Local');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-000000287001', '00000000-0000-0000-0000-0000000287a1', '1', 'VACIO', 'kg', 0, 20000),
  ('00000000-0000-0000-0000-000000287002', '00000000-0000-0000-0000-0000000287a1', '2', 'Asado', 'kg', 0, 15000),
  ('00000000-0000-0000-0000-000000287003', '00000000-0000-0000-0000-0000000287a1', '3', 'Picada común', 'kg', 0, 9000);
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000287a3', 'duenio@287');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000287a3', '00000000-0000-0000-0000-0000000287a1', '00000000-0000-0000-0000-0000000287a2', 'Dueña', 'owner');

-- Un despiece de verdad de 100 kg: vacío 30 (con producto), asado 20 (SIN producto, pero en Stock hay "Asado"),
-- hueso 20 sin precio (merma).
insert into carcass_batches (id, company_id, branch_id, batch_date, animal_type, total_weight, total_cost) values
  ('00000000-0000-0000-0000-000000287b01', '00000000-0000-0000-0000-0000000287a1', '00000000-0000-0000-0000-0000000287a2', current_date - 3, 'Vaca / media res', 100, 1000000);
insert into carcass_cuts (batch_id, cut_name, weight, unit_price, product_id, from_template) values
  ('00000000-0000-0000-0000-000000287b01', 'Vacío', 30, 20000, '00000000-0000-0000-0000-000000287001', false),
  ('00000000-0000-0000-0000-000000287b01', 'Asado', 20, 15000, null, false),
  ('00000000-0000-0000-0000-000000287b01', 'Hueso', 20, 0, null, false);
-- Desde 289 esa res pesada ya arma "Mi despiece" sola; acá se prueba lo de 287 sin lista.
delete from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000287a1';

-- Una carga de 3 medias (300 kg), sin cortes de siempre: se reparte con ese despiece, en proporción.
insert into carcass_batches (id, company_id, branch_id, batch_date, animal_type, total_weight, total_cost) values
  ('00000000-0000-0000-0000-000000287b02', '00000000-0000-0000-0000-0000000287a1', '00000000-0000-0000-0000-0000000287a2', current_date, 'Vaca / media res', 300, 3000000),
  ('00000000-0000-0000-0000-000000287b03', '00000000-0000-0000-0000-0000000287a1', '00000000-0000-0000-0000-0000000287a2', current_date, 'Vaca / media res', 110, 1100000);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000287a3', true);

do $$
declare r jsonb; v numeric; n int;
begin
  r := public.fill_carcass_batch('00000000-0000-0000-0000-000000287b02', true);
  if (r->>'cuts')::int <> 2 then raise exception 'carga de 300 kg: esperaba 2 cortes, dio %', r; end if;
  if (r->'source'->>'any')::boolean is not true then raise exception 'tenía que decir que usó un despiece de otro peso: %', r; end if;
  select weight into v from carcass_cuts where batch_id = '00000000-0000-0000-0000-000000287b02' and cut_name = 'Vacío';
  if v <> 90 then raise exception 'vacío: esperaba 90 kg, dio %', v; end if;
  -- El asado no traía producto: lo encuentra por nombre en Stock y suma stock.
  select count(*) into n from carcass_cuts c join inventory_movements m on m.id = c.inventory_movement_id
  where c.batch_id = '00000000-0000-0000-0000-000000287b02' and c.cut_name = 'Asado'
    and c.product_id = '00000000-0000-0000-0000-000000287002' and m.quantity = 60;
  if n <> 1 then raise exception 'asado: tenía que salir con el producto Asado y 60 kg de stock'; end if;
  -- No le cargó los típicos de fábrica: tenía un despiece de verdad.
  select count(*) into n from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000287a1';
  if n <> 0 then raise exception 'no tenía que crear cortes típicos, creó %', n; end if;
end $$;

-- "Usar esta res como mis cortes de siempre".
do $$
declare n int; v numeric;
begin
  n := public.save_carcass_batch_as_templates('00000000-0000-0000-0000-000000287b01');
  if n <> 3 then raise exception 'esperaba 3 cortes de siempre, dio %', n; end if;
  select yield_percent into v from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000287a1' and cut_name = 'Vacío';
  if v <> 30 then raise exception 'vacío: esperaba 30 %%, dio %', v; end if;
end $$;

-- Elegir el producto de un corte lo deja en los cortes de siempre.
do $$
declare v uuid; c uuid;
begin
  select id into c from carcass_cuts where batch_id = '00000000-0000-0000-0000-000000287b01' and cut_name = 'Hueso';
  perform public.save_carcass_cut(c, '00000000-0000-0000-0000-000000287b01', 'Hueso', '00000000-0000-0000-0000-000000287003', 20, 0);
  select product_id into v from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000287a1' and cut_name = 'Hueso';
  if v is distinct from '00000000-0000-0000-0000-000000287003' then raise exception 'el hueso tenía que recordar su producto, quedó %', v; end if;
end $$;

-- Cortes de siempre que pasan del 100 %: no reparte y dice por qué, con los repetidos.
do $$
declare r jsonb;
begin
  perform public.save_carcass_cut_template(null, 'Vaca / media res', 'vacio', 60, null, 9);
  r := public.fill_carcass_batch('00000000-0000-0000-0000-000000287b03', true);
  if (r->>'cuts')::int <> 0 then raise exception 'con 130 %% no tenía que repartir: %', r; end if;
  if r->'problem'->>'kind' <> 'over' or (r->'problem'->>'pct')::numeric <> 130 then raise exception 'tenía que avisar que pasa del 100 %%: %', r; end if;
  if not (r->'problem'->'repeated') ? 'Vacío' and not (r->'problem'->'repeated') ? 'vacio' then
    raise exception 'tenía que nombrar el vacío repetido: %', r;
  end if;
end $$;

rollback;
