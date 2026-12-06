-- Pruebas de la migración 289 (la media pesada arma "Mi despiece" sola). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000289a1', 'Despiece 289', 9891, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000289a2', '00000000-0000-0000-0000-0000000289a1', 'Local');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-000000289001', '00000000-0000-0000-0000-0000000289a1', '1', 'Vacío', 'kg', 0, 20000),
  ('00000000-0000-0000-0000-000000289002', '00000000-0000-0000-0000-0000000289a1', '2', 'Asado', 'kg', 0, 15000);
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000289a3', 'duenio@289');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000289a3', '00000000-0000-0000-0000-0000000289a1', '00000000-0000-0000-0000-0000000289a2', 'Dueña', 'owner');

-- Tenía la lista de fábrica que pasaba del 100 %.
insert into carcass_cut_templates (company_id, animal_type, cut_name, yield_percent) values
  ('00000000-0000-0000-0000-0000000289a1', 'Vaca / media res', 'Cuadrada', 60),
  ('00000000-0000-0000-0000-0000000289a1', 'Vaca / media res', 'cuadrada', 53);

-- Tres reses: una de 100 kg que va a pesar, una de 110 que entra después y otra de 120 para la segunda pesada.
insert into carcass_batches (id, company_id, branch_id, batch_date, animal_type, total_weight, total_cost) values
  ('00000000-0000-0000-0000-000000289b01', '00000000-0000-0000-0000-0000000289a1', '00000000-0000-0000-0000-0000000289a2', current_date - 5, 'Vaca / media res', 100, 1000000),
  ('00000000-0000-0000-0000-000000289b02', '00000000-0000-0000-0000-0000000289a1', '00000000-0000-0000-0000-0000000289a2', current_date - 1, 'Vaca / media res', 110, 1100000),
  ('00000000-0000-0000-0000-000000289b03', '00000000-0000-0000-0000-0000000289a1', '00000000-0000-0000-0000-0000000289a2', current_date, 'Vaca / media res', 300, 3000000);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000289a3', true);

-- 1) Desposta la primera a mano: Vacío 30 (con producto), Asado 20, Hueso 10. Queda como Mi despiece sola.
do $$
declare n int; v numeric; p uuid;
begin
  perform public.save_carcass_cut(null, '00000000-0000-0000-0000-000000289b01', 'Vacío', '00000000-0000-0000-0000-000000289001', 30, 20000);
  perform public.save_carcass_cut(null, '00000000-0000-0000-0000-000000289b01', 'Asado', '00000000-0000-0000-0000-000000289002', 20, 15000);
  perform public.save_carcass_cut(null, '00000000-0000-0000-0000-000000289b01', 'Hueso', null, 10, 0);
  select count(*), sum(yield_percent) into n, v from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000289a1';
  if n <> 3 or v <> 60 then raise exception 'Mi despiece: esperaba 3 cortes y 60 %%, dio % y %', n, v; end if;
  select product_id into p from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000289a1' and cut_name = 'Asado';
  if p is distinct from '00000000-0000-0000-0000-000000289002' then raise exception 'el asado tenía que quedar con su producto'; end if;
end $$;

-- 2) Llega la de 110: se reparte con esos % y suma stock, sin elegir nada. Repartir no rearma la lista.
do $$
declare r jsonb; v numeric; n int;
begin
  r := public.fill_carcass_batch('00000000-0000-0000-0000-000000289b02', false);
  select weight into v from carcass_cuts where batch_id = '00000000-0000-0000-0000-000000289b02' and cut_name = 'Vacío';
  if v <> 33 then raise exception 'vacío en 110 kg: esperaba 33, dio % (%)', v, r; end if;
  select count(*) into n from carcass_cuts c join inventory_movements m on m.id = c.inventory_movement_id
  where c.batch_id = '00000000-0000-0000-0000-000000289b02' and m.quantity = 22;
  if n <> 1 then raise exception 'el asado (22 kg) tenía que sumar stock'; end if;
  select count(*) into n from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000289a1';
  if n <> 3 then raise exception 'repartir no tenía que tocar Mi despiece, quedó con %', n; end if;
end $$;

-- 3) Pesa la de 110 de verdad (vacío 39,6 = 36 %) con "Listo, la pesé": Mi despiece pasa al promedio de las dos.
do $$
declare v numeric; c uuid;
begin
  select id into c from carcass_cuts where batch_id = '00000000-0000-0000-0000-000000289b02' and cut_name = 'Vacío';
  perform public.save_carcass_cut(c, '00000000-0000-0000-0000-000000289b02', 'Vacío', '00000000-0000-0000-0000-000000289001', 39.6, 20000);
  -- Corregir un solo corte no alcanza: los otros siguen como los repartió el sistema.
  select yield_percent into v from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000289a1' and cut_name = 'Vacío';
  if v <> 30 then raise exception 'con la res a medio pesar no tenía que cambiar: %', v; end if;
  perform public.mark_carcass_batch_weighed('00000000-0000-0000-0000-000000289b02');
  -- (30 + 39,6) / (100 + 110) = 33,14 %
  select yield_percent into v from carcass_cut_templates where company_id = '00000000-0000-0000-0000-0000000289a1' and cut_name = 'Vacío';
  if v <> 33.14 then raise exception 'vacío promedio: esperaba 33,14 %%, dio %', v; end if;
end $$;

rollback;
