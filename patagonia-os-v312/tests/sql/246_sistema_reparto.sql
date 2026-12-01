-- Pruebas de la migración 246 (Sistema de Reparto). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

-- R: empresa de Reparto (sin 'venta_ruta'). N: empresa común sin nada.
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2171', 'Reparto R', 92171, 'estandar', '{reparto}'),
  ('00000000-0000-0000-0000-0000000d2172', 'Comercial N', 92172, 'estandar', '{}');
insert into branches (id, company_id, name, is_vehicle) values
  ('00000000-0000-0000-0000-0000000d2173', '00000000-0000-0000-0000-0000000d2171', 'Depósito', false),
  ('00000000-0000-0000-0000-0000000d2174', '00000000-0000-0000-0000-0000000d2171', 'Camión', true),
  ('00000000-0000-0000-0000-0000000d2175', '00000000-0000-0000-0000-0000000d2172', 'Única', false);
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2176', 'duenio@r'), ('00000000-0000-0000-0000-0000000d2177', 'duenio@n');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2176', '00000000-0000-0000-0000-0000000d2171', '00000000-0000-0000-0000-0000000d2173', 'Dueño R', 'owner'),
  ('00000000-0000-0000-0000-0000000d2177', '00000000-0000-0000-0000-0000000d2172', '00000000-0000-0000-0000-0000000d2175', 'Dueño N', 'owner');

-- 'reparto' quedó en la lista de set_company_feature (sin perder las de antes).
do $$
declare v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''reparto''' in v_def) = 0 then raise exception 'set_company_feature no acepta reparto'; end if;
  if position('''freezer''' in v_def) = 0 or position('''venta_ruta''' in v_def) = 0 then raise exception 'se perdieron claves de la lista'; end if;
end $$;

set local role authenticated;

-- La empresa de Reparto usa la venta en ruta y los recorridos sin tener 'venta_ruta'.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2176', true);
do $$
declare v uuid;
begin
  v := public.delivery_route_save(null, 'Lunes', '00000000-0000-0000-0000-0000000d2174', array[1]::smallint[], null);
  if (select count(*) from delivery_routes) <> 1 then raise exception 'Reparto no ve su recorrido'; end if;
  perform public.route_vehicle_status('00000000-0000-0000-0000-0000000d2174');
end $$;

-- La empresa común sigue sin venta en ruta.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2177', true);
do $$
begin
  begin
    perform public.delivery_route_save(null, 'X', null, '{}', null);
    raise exception 'una empresa común usó la venta en ruta';
  exception when raise_exception then if sqlerrm = 'una empresa común usó la venta en ruta' then raise; end if;
  end;
  if public.delivery_routes_enabled() then raise exception 'recorridos habilitados sin reparto ni venta_ruta'; end if;
end $$;

reset role;
select 'ok 246_sistema_reparto';
rollback;
