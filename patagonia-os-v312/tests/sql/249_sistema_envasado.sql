-- Pruebas de la migración 249 (Sistema Envasado: clave nueva y baja de paquetes vencidos). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

do $$
declare v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_envasado''' in v_def) = 0 then raise exception 'set_company_feature no acepta sistema_envasado'; end if;
  if position('''sistema_frigorifico''' in v_def) = 0 or position('''reparto''' in v_def) = 0 then raise exception 'se perdieron claves de la lista'; end if;
end $$;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2341', 'Envasado 234', 92341, 'planta', '{sistema_envasado}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2342', '00000000-0000-0000-0000-0000000d2341', 'Planta'),
  ('00000000-0000-0000-0000-0000000d2343', '00000000-0000-0000-0000-0000000d2341', 'Local');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2344', 'duenio@envasado234'), ('00000000-0000-0000-0000-0000000d2345', 'cajera@envasado234');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2344', '00000000-0000-0000-0000-0000000d2341', '00000000-0000-0000-0000-0000000d2342', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2345', '00000000-0000-0000-0000-0000000d2341', '00000000-0000-0000-0000-0000000d2343', 'Cajera', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2346', '00000000-0000-0000-0000-0000000d2341', '10', 'Vacío', 'kg', 8000, 14000);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2341', '00000000-0000-0000-0000-0000000d2342', '00000000-0000-0000-0000-0000000d2346', 'adjustment', 20, 'inicial');

create temp table t234 (k text primary key, v uuid) on commit drop;
grant all on t234 to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2344', true);
do $$
declare
  v_ids uuid[];
  v_r jsonb;
begin
  perform public.planta_pack('00000000-0000-0000-0000-0000000d2342', '00000000-0000-0000-0000-0000000d2346', array[1.2, 1.5, 0.9]::numeric[], null, public.today_ar());  -- vence hoy (envasar con fecha pasada no se puede)
  select array_agg(id order by number) into v_ids from planta_packages where company_id = '00000000-0000-0000-0000-0000000d2341';
  if cardinality(v_ids) <> 3 then raise exception 'no se envasaron los 3 paquetes'; end if;

  -- Motivo obligatorio y solo paquetes de este local.
  begin
    perform public.planta_discard_packages('00000000-0000-0000-0000-0000000d2342', v_ids[1:1], 'cualquiera', null);
    raise exception 'aceptó un motivo inventado';
  exception when raise_exception then if sqlerrm = 'aceptó un motivo inventado' then raise; end if;
  end;
  begin
    perform public.planta_discard_packages('00000000-0000-0000-0000-0000000d2343', v_ids[1:1], 'vencido', null);
    raise exception 'dio de baja un paquete de otro local';
  exception when raise_exception then if sqlerrm = 'dio de baja un paquete de otro local' then raise; end if;
  end;

  v_r := public.planta_discard_packages('00000000-0000-0000-0000-0000000d2342', v_ids[1:2], 'vencido', null);
  if (v_r->>'packages')::int <> 2 or (v_r->>'quantity')::numeric <> 2.7 then raise exception 'la baja no dio 2 paquetes / 2,7 kg: %', v_r; end if;
  if (select count(*) from planta_packages where id = any(v_ids[1:2]) and status = 'decomisado' and stock_waste_id is not null) <> 2 then
    raise exception 'los paquetes no quedaron decomisados';
  end if;
  if (select count(*) from stock_wastes where barcode like 'PQ%' and reason = 'vencido') <> 2 then raise exception 'no se cargaron los decomisos'; end if;
  -- Dos veces no.
  begin
    perform public.planta_discard_packages('00000000-0000-0000-0000-0000000d2342', v_ids[1:1], 'vencido', null);
    raise exception 'dio de baja dos veces';
  exception when raise_exception then if sqlerrm = 'dio de baja dos veces' then raise; end if;
  end;
  insert into t234 values ('p3', v_ids[3]);
end $$;

-- El stock bajó 2,7 kg (20 − 2,7).
reset role;
do $$
begin
  if (select sum(quantity) from inventory_movements where branch_id = '00000000-0000-0000-0000-0000000d2342' and product_id = '00000000-0000-0000-0000-0000000d2346') <> 17.3 then
    raise exception 'el stock no bajó lo decomisado';
  end if;
end $$;

-- La cajera no da de baja.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2345', true);
do $$
begin
  begin
    perform public.planta_discard_packages('00000000-0000-0000-0000-0000000d2343', array[(select v from t234 where k = 'p3')], 'vencido', null);
    raise exception 'la cajera dio de baja';
  exception when raise_exception then if sqlerrm = 'la cajera dio de baja' then raise; end if;
  end;
end $$;

reset role;
select 'ok 249_sistema_envasado';
rollback;
