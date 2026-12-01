-- Pruebas de la migración 257 (padrones de IIBB y configuración de agente). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2571', 'Súper 257', 92571, 'full', '{sistema_supermercado}'),
  ('00000000-0000-0000-0000-0000000d2572', 'Otro 257', 92572, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2573', '00000000-0000-0000-0000-0000000d2571', 'Sucursal 1'),
  ('00000000-0000-0000-0000-0000000d2574', '00000000-0000-0000-0000-0000000d2572', 'Única');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2575', 'duenio@super257'), ('00000000-0000-0000-0000-0000000d2576', 'encargado@super257'),
  ('00000000-0000-0000-0000-0000000d2577', 'duenio@otro257');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2575', '00000000-0000-0000-0000-0000000d2571', '00000000-0000-0000-0000-0000000d2573', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2576', '00000000-0000-0000-0000-0000000d2571', '00000000-0000-0000-0000-0000000d2573', 'Encargado', 'manager'),
  ('00000000-0000-0000-0000-0000000d2577', '00000000-0000-0000-0000-0000000d2572', '00000000-0000-0000-0000-0000000d2574', 'Dueño', 'owner');
insert into customers (id, company_id, branch_id, name, number, tax_id) values
  ('00000000-0000-0000-0000-0000000d2578', '00000000-0000-0000-0000-0000000d2571', '00000000-0000-0000-0000-0000000d2573', 'Almacén Rosa', 1, '30-71234567-8'),
  ('00000000-0000-0000-0000-0000000d2579', '00000000-0000-0000-0000-0000000d2571', '00000000-0000-0000-0000-0000000d2573', 'Sin CUIT', 2, null);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2575', true);
do $$
declare v jsonb;
begin
  perform public.save_iibb_agent_setting('Buenos Aires (ARBA)', 'percepcion', true, 1000, 'neto', null, 'Confirmar con el contador');
  perform public.save_iibb_agent_setting('Buenos Aires (ARBA)', 'percepcion', false, 2000, 'neto', null, null);
  if (select count(*) from iibb_agent_settings) <> 1 or (select min_base from iibb_agent_settings) <> 2000 then raise exception 'no actualizó la configuración'; end if;

  v := public.import_iibb_padron('Buenos Aires (ARBA)', 'percepcion',
    jsonb_build_array(jsonb_build_object('cuit', '30712345678', 'rate', 2.5, 'valid_from', date_trunc('month', current_date)::date, 'valid_to', (date_trunc('month', current_date) + interval '1 month - 1 day')::date)));
  if (v->>'rows')::int <> 1 then raise exception 'no cargó el padrón: %', v; end if;
  -- Volver a cargar el mismo período reemplaza (no duplica).
  v := public.import_iibb_padron('Buenos Aires (ARBA)', 'percepcion',
    jsonb_build_array(jsonb_build_object('cuit', '30712345678', 'rate', 3, 'valid_from', date_trunc('month', current_date)::date, 'valid_to', (date_trunc('month', current_date) + interval '1 month - 1 day')::date)));
  if (select count(*) from iibb_padron) <> 1 or (select rate from iibb_padron) <> 3 then raise exception 'duplicó el padrón'; end if;

  if (select rate from public.customer_iibb_rates(null) where customer_id = '00000000-0000-0000-0000-0000000d2578') <> 3 then
    raise exception 'el cliente no tomó su alícuota';
  end if;
  if (select count(*) from public.customer_iibb_rates(current_date + 62)) <> 0 then raise exception 'tomó un padrón vencido'; end if;
end $$;

-- El encargado no carga padrones; otra empresa no los ve.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2576', true);
do $$
begin
  begin
    perform public.import_iibb_padron('X', 'percepcion', '[]');
    raise exception 'el encargado cargó un padrón';
  exception when raise_exception then if sqlerrm = 'el encargado cargó un padrón' then raise; end if;
  end;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2577', true);
do $$
begin
  if (select count(*) from iibb_padron) <> 0 or (select count(*) from public.customer_iibb_rates(null)) <> 0 then raise exception 'otra empresa ve el padrón'; end if;
end $$;

reset role;
select 'ok 257_super_padrones_iibb';
rollback;
