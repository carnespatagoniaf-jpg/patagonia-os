-- Pruebas de la migración 290 (Despiece, Etapa 4: faltantes por corte). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000290a1', 'Despiece 290', 9901, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000290a2', '00000000-0000-0000-0000-0000000290a1', 'Local'),
  ('00000000-0000-0000-0000-0000000290a4', '00000000-0000-0000-0000-0000000290a1', 'Otro local');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-000000290001', '00000000-0000-0000-0000-0000000290a1', '1', 'Vacío', 'kg', 12000, 20000),
  ('00000000-0000-0000-0000-000000290002', '00000000-0000-0000-0000-0000000290a1', '2', 'Asado', 'kg', 10000, 15000),
  ('00000000-0000-0000-0000-000000290003', '00000000-0000-0000-0000-0000000290a1', '3', 'Gaseosa', 'unit', 500, 1000);
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000290a3', 'duenio@290'),
  ('00000000-0000-0000-0000-0000000290a5', 'mira@290'),
  ('00000000-0000-0000-0000-0000000290a6', 'encargado@290');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000290a3', '00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', 'Dueña', 'owner'),
  ('00000000-0000-0000-0000-0000000290a5', '00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', 'Solo mira', 'readonly'),
  ('00000000-0000-0000-0000-0000000290a6', '00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a4', 'Encargado del otro', 'manager');

insert into carcass_batches (id, company_id, branch_id, batch_date, animal_type, total_weight, total_cost) values
  ('00000000-0000-0000-0000-000000290b01', '00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', current_date - 2, 'Vaca / media res', 100, 1000000);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000290a3', true);
select public.save_carcass_cut(null, '00000000-0000-0000-0000-000000290b01', 'Vacío', '00000000-0000-0000-0000-000000290001', 30, 20000);
select public.save_carcass_cut(null, '00000000-0000-0000-0000-000000290b01', 'Asado', '00000000-0000-0000-0000-000000290002', 20, 15000);
reset role;

-- Ventas, decomiso y cosas que no son carne que faltó.
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reference_type, reason, created_at) values
  ('00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', '00000000-0000-0000-0000-000000290001', 'sale', -25, 'pos_sale', 'prueba', now()),
  ('00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', '00000000-0000-0000-0000-000000290001', 'sale_void', 1, 'pos_sale_void', 'prueba', now()),
  ('00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', '00000000-0000-0000-0000-000000290001', 'waste', -1, 'stock_waste', 'prueba', now()),
  -- Venta vieja: fuera del período, pero cuenta para lo que hay hoy.
  ('00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', '00000000-0000-0000-0000-000000290002', 'sale', -5, 'pos_sale', 'prueba', now() - interval '60 days'),
  -- Reinicio de soporte: no es un faltante.
  ('00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a2', '00000000-0000-0000-0000-000000290002', 'adjustment', -3, 'support_reset', 'prueba', now()),
  -- En el otro local no cuenta.
  ('00000000-0000-0000-0000-0000000290a1', '00000000-0000-0000-0000-0000000290a4', '00000000-0000-0000-0000-000000290001', 'sale', -7, 'pos_sale', 'prueba', now());

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000290a3', true);

-- Cuenta el vacío: el sistema dice 5 (30 − 25 + 1 − 1) y hay 3: faltan 2.
select public.adjust_stock_counts('00000000-0000-0000-0000-0000000290a2', '[{"product_id": "00000000-0000-0000-0000-000000290001", "counted": 3}]'::jsonb, 'Control del despiece');

do $$
declare r jsonb; v jsonb; a jsonb;
begin
  r := public.carcass_cut_control('00000000-0000-0000-0000-0000000290a2', public.carcass_type_key('Vaca / media res'), 30);
  if jsonb_array_length(r) <> 2 then raise exception 'esperaba 2 cortes (sin la gaseosa), dio %', r; end if;
  select x into v from jsonb_array_elements(r) x where x->>'name' = 'Vacío';
  if (v->>'carcass')::numeric <> 30 or (v->>'sold')::numeric <> 24 or (v->>'wasted')::numeric <> 1
     or (v->>'missing')::numeric <> 2 or (v->>'stock')::numeric <> 3 or coalesce((v->>'cost')::numeric, 0) <= 0 then
    raise exception 'vacío mal: %', v;
  end if;
  if v->>'last_count' is null then raise exception 'el vacío tenía que tener fecha de conteo'; end if;
  select x into a from jsonb_array_elements(r) x where x->>'name' = 'Asado';
  if (a->>'sold')::numeric <> 0 or (a->>'missing')::numeric <> 0 or (a->>'stock')::numeric <> 12 then
    raise exception 'asado mal (la venta vieja y el reinicio no cuentan en el período): %', a;
  end if;
  if a->>'last_count' is not null then raise exception 'el reinicio de soporte no es un conteo'; end if;
end $$;

-- Solo mira: ve los kilos, no el costo.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000290a5', true);
do $$
declare r jsonb;
begin
  r := public.carcass_cut_control('00000000-0000-0000-0000-0000000290a2', public.carcass_type_key('Vaca / media res'), 30);
  if r->0->'cost' <> 'null'::jsonb then raise exception 'solo mira no tenía que ver el costo: %', r->0; end if;
end $$;

-- El encargado de otro local no ve este.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000290a6', true);
do $$
begin
  perform public.carcass_cut_control('00000000-0000-0000-0000-0000000290a2', public.carcass_type_key('Vaca / media res'), 30);
  raise exception 'el encargado del otro local no tenía que ver este';
exception when others then
  if sqlerrm not like 'Solo los cortes de tu sucursal%' then raise; end if;
end $$;

rollback;
