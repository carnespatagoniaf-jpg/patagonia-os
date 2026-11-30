-- Pruebas de la migración 216 (Recorridos y hoja de ruta). Se deshace al final.
-- Las fechas son las de Argentina (como delivery_route_sheet), no current_date (UTC): entre las 21 y las 24 son días distintos.
\set ON_ERROR_STOP 1
begin;

-- A: reparto con venta en ruta, dos camiones. B: otra empresa con venta en ruta. C: sin venta en ruta.
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2161', 'Reparto A', 92161, 'estandar', '{venta_ruta}'),
  ('00000000-0000-0000-0000-0000000d2162', 'Reparto B', 92162, 'estandar', '{venta_ruta}'),
  ('00000000-0000-0000-0000-0000000d2163', 'Sin ruta', 92163, 'estandar', '{}');
insert into branches (id, company_id, name, is_vehicle) values
  ('00000000-0000-0000-0000-0000000d2101', '00000000-0000-0000-0000-0000000d2161', 'Depósito', false),
  ('00000000-0000-0000-0000-0000000d2102', '00000000-0000-0000-0000-0000000d2161', 'Camión 1', true),
  ('00000000-0000-0000-0000-0000000d2103', '00000000-0000-0000-0000-0000000d2161', 'Camión 2', true),
  ('00000000-0000-0000-0000-0000000d2104', '00000000-0000-0000-0000-0000000d2162', 'Única', false),
  ('00000000-0000-0000-0000-0000000d2105', '00000000-0000-0000-0000-0000000d2163', 'Única', false);
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2111', 'duenio@a'), ('00000000-0000-0000-0000-0000000d2112', 'chofer1@a'),
  ('00000000-0000-0000-0000-0000000d2113', 'chofer2@a'), ('00000000-0000-0000-0000-0000000d2114', 'duenio@b'),
  ('00000000-0000-0000-0000-0000000d2115', 'duenio@c');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2111', '00000000-0000-0000-0000-0000000d2161', '00000000-0000-0000-0000-0000000d2101', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2112', '00000000-0000-0000-0000-0000000d2161', '00000000-0000-0000-0000-0000000d2102', 'Chofer 1', 'cashier'),
  ('00000000-0000-0000-0000-0000000d2113', '00000000-0000-0000-0000-0000000d2161', '00000000-0000-0000-0000-0000000d2103', 'Chofer 2', 'cashier'),
  ('00000000-0000-0000-0000-0000000d2114', '00000000-0000-0000-0000-0000000d2162', '00000000-0000-0000-0000-0000000d2104', 'Dueño B', 'owner'),
  ('00000000-0000-0000-0000-0000000d2115', '00000000-0000-0000-0000-0000000d2163', '00000000-0000-0000-0000-0000000d2105', 'Dueño C', 'owner');
insert into customers (id, company_id, branch_id, name, phone, number) values
  ('00000000-0000-0000-0000-0000000d2121', '00000000-0000-0000-0000-0000000d2161', '00000000-0000-0000-0000-0000000d2101', 'Carnicería Don José', '1155550001', 1),
  ('00000000-0000-0000-0000-0000000d2122', '00000000-0000-0000-0000-0000000d2161', '00000000-0000-0000-0000-0000000d2101', 'Rotisería La Esquina', null, 2),
  ('00000000-0000-0000-0000-0000000d2123', '00000000-0000-0000-0000-0000000d2161', '00000000-0000-0000-0000-0000000d2101', 'Almacén Rosa', null, 3),
  ('00000000-0000-0000-0000-0000000d2124', '00000000-0000-0000-0000-0000000d2162', '00000000-0000-0000-0000-0000000d2104', 'Cliente de B', null, 1);

-- Una venta en ruta del camión 1 a Don José, hecha hoy (se ve en la hoja como "vendido").
insert into customer_charges (id, company_id, customer_id, charge_date, amount, reason) values
  ('00000000-0000-0000-0000-0000000d2131', '00000000-0000-0000-0000-0000000d2161', '00000000-0000-0000-0000-0000000d2121', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 85000, 'Venta en ruta');
insert into route_sales (company_id, client_id, vehicle_branch_id, customer_id, charge_id, total, paid) values
  ('00000000-0000-0000-0000-0000000d2161', gen_random_uuid(), '00000000-0000-0000-0000-0000000d2102', '00000000-0000-0000-0000-0000000d2121',
   '00000000-0000-0000-0000-0000000d2131', 85000, 50000);

set local role authenticated;

-- Dueño A arma el recorrido "Martes y viernes: Quilmes" en el camión 1.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2111', true);
do $$
declare v uuid; n integer;
begin
  v := public.delivery_route_save(null, '  Quilmes  ', '00000000-0000-0000-0000-0000000d2102', array[5, 2, 2]::smallint[], null);
  perform set_config('test.route', v::text, false);
  if (select weekdays from delivery_routes where id = v) <> array[2, 5]::smallint[] then raise exception 'los días no quedaron ordenados y sin repetir'; end if;
  if (select name from delivery_routes where id = v) <> 'Quilmes' then raise exception 'el nombre no se limpió'; end if;

  n := public.delivery_route_set_stops(v, '[
    {"customer_id":"00000000-0000-0000-0000-0000000d2122","address":"Mitre 123","notes":"Entrar por atrás"},
    {"customer_id":"00000000-0000-0000-0000-0000000d2121","address":" "},
    {"customer_id":"00000000-0000-0000-0000-0000000d2123"}]'::jsonb);
  if n <> 3 then raise exception 'esperaba 3 paradas, hay %', n; end if;
  if (select address from delivery_route_stops where route_id = v and customer_id = '00000000-0000-0000-0000-0000000d2121') is not null then
    raise exception 'la dirección vacía no quedó en null';
  end if;

  -- Cliente repetido, cliente de otra empresa, nombre vacío, día 8, camión que no es camión: no.
  begin
    perform public.delivery_route_set_stops(v, '[{"customer_id":"00000000-0000-0000-0000-0000000d2121"},{"customer_id":"00000000-0000-0000-0000-0000000d2121"}]'::jsonb);
    raise exception 'aceptó un cliente repetido';
  exception when raise_exception then if sqlerrm = 'aceptó un cliente repetido' then raise; end if;
  end;
  begin
    perform public.delivery_route_set_stops(v, '[{"customer_id":"00000000-0000-0000-0000-0000000d2124"}]'::jsonb);
    raise exception 'aceptó un cliente de otra empresa';
  exception when raise_exception then if sqlerrm = 'aceptó un cliente de otra empresa' then raise; end if;
  end;
  begin
    perform public.delivery_route_save(null, '   ', null, '{}', null);
    raise exception 'aceptó un recorrido sin nombre';
  exception when raise_exception then if sqlerrm = 'aceptó un recorrido sin nombre' then raise; end if;
  end;
  begin
    perform public.delivery_route_save(null, 'X', null, array[8]::smallint[], null);
    raise exception 'aceptó el día 8';
  exception when raise_exception then if sqlerrm = 'aceptó el día 8' then raise; end if;
  end;
  begin
    perform public.delivery_route_save(null, 'X', '00000000-0000-0000-0000-0000000d2101', '{}', null);
    raise exception 'aceptó un depósito como camión';
  exception when raise_exception then if sqlerrm = 'aceptó un depósito como camión' then raise; end if;
  end;

  -- La lista falló entera: siguen las 3 paradas de antes.
  if (select count(*) from delivery_route_stops where route_id = v) <> 3 then raise exception 'un error dejó la lista a medias'; end if;
end $$;

-- Chofer 1 (su camión): ve la hoja, marca visitas; no puede armar recorridos.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2112', true);
do $$
declare v uuid := current_setting('test.route')::uuid; s jsonb; st jsonb;
begin
  s := public.delivery_route_sheet(v, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
  if jsonb_array_length(s->'stops') <> 3 then raise exception 'la hoja no tiene 3 paradas'; end if;
  if s->'stops'->0->>'name' <> 'Rotisería La Esquina' then raise exception 'el orden no se respetó: %', s->'stops'->0->>'name'; end if;
  st := s->'stops'->1;
  if (st->>'sold')::numeric <> 85000 or (st->>'paid')::numeric <> 50000 or (st->>'sales')::int <> 1 then
    raise exception 'lo vendido hoy a Don José no aparece: %', st;
  end if;
  if (s->'stops'->0->>'sold')::numeric <> 0 then raise exception 'aparece vendido a quien no se le vendió'; end if;
  -- Otro día: nada vendido.
  if (public.delivery_route_sheet(v, (now() at time zone 'America/Argentina/Buenos_Aires')::date - 1)->'stops'->1->>'sold')::numeric <> 0 then raise exception 'lo de hoy aparece ayer'; end if;

  perform public.delivery_visit_mark(v, '00000000-0000-0000-0000-0000000d2122', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'no_estaba', 'Cerrado');
  perform public.delivery_visit_mark(v, '00000000-0000-0000-0000-0000000d2122', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'no_estaba', 'Cerrado');  -- reintento sin señal
  perform public.delivery_visit_mark(v, '00000000-0000-0000-0000-0000000d2121', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'visitado', null);
  if (select count(*) from delivery_visits where route_id = v) <> 2 then raise exception 'el reintento duplicó la visita'; end if;
  s := public.delivery_route_sheet(v, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
  if s->'stops'->0->>'status' <> 'no_estaba' or s->'stops'->0->>'visit_note' <> 'Cerrado' then raise exception 'no se ve la visita marcada'; end if;
  -- Cambiar y desmarcar.
  perform public.delivery_visit_mark(v, '00000000-0000-0000-0000-0000000d2122', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'no_quiso', null);
  if (select status from delivery_visits where route_id = v and customer_id = '00000000-0000-0000-0000-0000000d2122') <> 'no_quiso' then raise exception 'no cambió la visita'; end if;
  perform public.delivery_visit_mark(v, '00000000-0000-0000-0000-0000000d2122', (now() at time zone 'America/Argentina/Buenos_Aires')::date, null, null);
  if exists (select 1 from delivery_visits where route_id = v and customer_id = '00000000-0000-0000-0000-0000000d2122') then raise exception 'no se desmarcó'; end if;

  begin
    perform public.delivery_visit_mark(v, '00000000-0000-0000-0000-0000000d2122', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'cualquiera', null);
    raise exception 'aceptó un estado inventado';
  exception when raise_exception then if sqlerrm = 'aceptó un estado inventado' then raise; end if;
  end;
  begin
    perform public.delivery_route_save(null, 'Del chofer', null, '{}', null);
    raise exception 'el chofer armó un recorrido';
  exception when raise_exception then if sqlerrm = 'el chofer armó un recorrido' then raise; end if;
  end;
  begin
    perform public.delivery_route_set_stops(v, '[]'::jsonb);
    raise exception 'el chofer cambió las paradas';
  exception when raise_exception then if sqlerrm = 'el chofer cambió las paradas' then raise; end if;
  end;
  -- Lee las tablas (para la lista de recorridos del teléfono).
  if (select count(*) from delivery_routes) <> 1 then raise exception 'el chofer no ve el recorrido'; end if;
end $$;

-- Chofer 2 (otro camión): no ve la hoja ni marca. Un recorrido sin camión, sí.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2113', true);
do $$
declare v uuid := current_setting('test.route')::uuid;
begin
  begin
    perform public.delivery_route_sheet(v, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
    raise exception 'el chofer 2 vio la hoja del camión 1';
  exception when raise_exception then if sqlerrm = 'el chofer 2 vio la hoja del camión 1' then raise; end if;
  end;
  begin
    perform public.delivery_visit_mark(v, '00000000-0000-0000-0000-0000000d2121', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'visitado', null);
    raise exception 'el chofer 2 marcó en el camión 1';
  exception when raise_exception then if sqlerrm = 'el chofer 2 marcó en el camión 1' then raise; end if;
  end;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2111', true);
do $$
declare v uuid;
begin
  v := public.delivery_route_save(null, 'Sin camión', null, array[1]::smallint[], null);
  perform public.delivery_route_set_stops(v, '[{"customer_id":"00000000-0000-0000-0000-0000000d2123"}]'::jsonb);
  perform set_config('test.route2', v::text, false);
  perform public.delivery_route_set_active(v, false);
  if (select active from delivery_routes where id = v) then raise exception 'no se dio de baja'; end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2113', true);
do $$
begin
  if jsonb_array_length(public.delivery_route_sheet(current_setting('test.route2')::uuid, (now() at time zone 'America/Argentina/Buenos_Aires')::date)->'stops') <> 1 then
    raise exception 'el chofer 2 no ve el recorrido sin camión';
  end if;
end $$;

-- Otra empresa: no ve nada ni puede tocar el recorrido de A.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2114', true);
do $$
declare v uuid := current_setting('test.route')::uuid;
begin
  if (select count(*) from delivery_routes) + (select count(*) from delivery_route_stops) + (select count(*) from delivery_visits) <> 0 then
    raise exception 'la empresa B ve recorridos de A';
  end if;
  begin
    perform public.delivery_route_sheet(v, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
    raise exception 'B leyó la hoja de A';
  exception when raise_exception then if sqlerrm = 'B leyó la hoja de A' then raise; end if;
  end;
  begin
    perform public.delivery_route_save(v, 'Robado', null, '{}', null);
    raise exception 'B editó el recorrido de A';
  exception when raise_exception then if sqlerrm = 'B editó el recorrido de A' then raise; end if;
  end;
end $$;

-- Empresa sin venta en ruta: no puede crear.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2115', true);
do $$
begin
  begin
    perform public.delivery_route_save(null, 'X', null, '{}', null);
    raise exception 'C creó un recorrido sin venta en ruta';
  exception when raise_exception then if sqlerrm = 'C creó un recorrido sin venta en ruta' then raise; end if;
  end;
end $$;

-- Nadie escribe las tablas directo (migración 175).
do $$
begin
  begin
    insert into delivery_visits (company_id, route_id, customer_id, visit_date, status)
    values ('00000000-0000-0000-0000-0000000d2161', current_setting('test.route')::uuid, '00000000-0000-0000-0000-0000000d2121', (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'visitado');
    raise exception 'se pudo escribir la tabla directo';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
select 'ok 218_delivery_routes';
rollback;
