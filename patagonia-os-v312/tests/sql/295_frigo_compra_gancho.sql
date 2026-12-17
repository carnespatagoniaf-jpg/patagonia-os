-- Pruebas de la migración 295 (Frigorífico: compra de medias en el gancho). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2951', 'Frigo 295', 92951, 'full', '{frigorifico}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2952', '00000000-0000-0000-0000-0000000d2951', 'Cámaras');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2953', 'duenio@frigo295');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2953', '00000000-0000-0000-0000-0000000d2951', '00000000-0000-0000-0000-0000000d2952', 'Dueño', 'owner');
insert into suppliers (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2954', '00000000-0000-0000-0000-0000000d2951', 'Frigorífico del Sur');
insert into customers (id, company_id, branch_id, name, number) values
  ('00000000-0000-0000-0000-0000000d2955', '00000000-0000-0000-0000-0000000d2951', '00000000-0000-0000-0000-0000000d2952', 'Carnicería Centro', 1);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2953', true);

create temp table t295 (k text primary key, v uuid) on commit drop;
grant all on t295 to authenticated;

do $$
declare
  v_cam uuid;
  v_r jsonb;
  v_dt public.frigo_dts%rowtype;
  v_p public.purchases%rowtype;
  v_ids uuid[];
  v_s jsonb;
  v_desc text;
begin
  v_cam := public.frigo_save_camara(null, 1, 'Cámara 1', null, true);

  -- Sin precio no entra.
  begin
    perform public.frigo_buy_medias('00000000-0000-0000-0000-0000000d2952', '00000000-0000-0000-0000-0000000d2954', current_date, 'A-1',
      'Novillo', 0, 0, 0, jsonb_build_array(jsonb_build_object('kg', 100, 'camara_id', v_cam)));
    raise exception 'aceptó una compra sin precio';
  exception when raise_exception then if sqlerrm = 'aceptó una compra sin precio' then raise; end if;
  end;

  -- 3 medias (cantidad impar), una con tropa y garrón del proveedor, con IVA y flete.
  v_r := public.frigo_buy_medias('00000000-0000-0000-0000-0000000d2952', '00000000-0000-0000-0000-0000000d2954', current_date, '0001-00000123',
    'Novillo', 5000, 21000, 15000, jsonb_build_array(
      jsonb_build_object('kg', 106.4, 'camara_id', v_cam, 'tropa', '812', 'garron', '45'),
      jsonb_build_object('kg', 98, 'camara_id', v_cam),
      jsonb_build_object('kg', 101.6, 'camara_id', v_cam)));
  if (v_r->>'medias')::int <> 3 or (v_r->>'total_kg')::numeric <> 306 or (v_r->>'first_number')::int <> 1 then
    raise exception 'resultado de la compra: %', v_r;
  end if;

  select * into v_dt from frigo_dts where id = (v_r->>'dt_id')::uuid;
  if v_dt.origin_kind <> 'compra' or v_dt.status <> 'faenado' or v_dt.heads <> 2 or v_dt.price_basis <> 'gancho' or v_dt.price <> 5000
     or v_dt.freight <> 15000 or v_dt.tropa is not null or v_dt.producer <> 'Frigorífico del Sur' then
    raise exception 'DT de la compra: %', to_jsonb(v_dt);
  end if;
  select * into v_p from purchases where id = v_dt.purchase_id;
  if v_p.total <> 306 * 5000 + 21000 or v_p.tax_amount <> 21000 or v_p.status <> 'active' or v_p.invoice_number <> '0001-00000123' then
    raise exception 'compra al proveedor: %', to_jsonb(v_p);
  end if;
  if (select count(*) from purchase_items where purchase_id = v_p.id and product_id is null and quantity = 306) <> 1 then
    raise exception 'renglón de la compra';
  end if;
  if (select count(*) from frigo_medias where dt_id = v_dt.id and salida_id is null) <> 3 then raise exception 'no entraron las 3 medias'; end if;
  if not exists (select 1 from frigo_medias where dt_id = v_dt.id and garron = 1 and tropa = 812 and ext_garron = '45' and kg = 106.4) then
    raise exception 'no guardó la tropa y el garrón del proveedor';
  end if;
  if not exists (select 1 from frigo_medias where dt_id = v_dt.id and garron = 2 and tropa = 0) then raise exception 'tropa desconocida no es 0'; end if;

  -- Una faena el mismo día sigue la numeración (no repite garrón).
  perform public.frigo_slaughter(public.frigo_create_dt('00000000-0000-0000-0000-0000000d2952', 'DT-9', current_date, 'Productor', null, null, 'Vaca', 1, null),
    501, current_date, jsonb_build_array(jsonb_build_object('kg', 90, 'camara_id', v_cam), jsonb_build_object('kg', 91, 'camara_id', v_cam)));
  if not exists (select 1 from frigo_medias where tropa = 501 and garron = 4) then raise exception 'la faena no siguió desde el 4'; end if;

  -- No puede ser faena a terceros.
  begin
    perform public.frigo_set_dt_owner(v_dt.id, '00000000-0000-0000-0000-0000000d2955', 'cabeza', 1000);
    raise exception 'una compra pasó a faena a terceros';
  exception when raise_exception then if sqlerrm = 'una compra pasó a faena a terceros' then raise; end if;
  end;

  -- Venta de 2 de las 3 a un cliente: el renglón dice "compra".
  select array_agg(id order by garron) into v_ids from frigo_medias where dt_id = v_dt.id and garron in (1, 2);
  v_s := public.frigo_create_salida('00000000-0000-0000-0000-0000000d2952', current_date, 'cliente', '00000000-0000-0000-0000-0000000d2955',
    null, null, 6500, v_ids, null);
  if (v_s->>'total')::numeric <> round(106.4 * 6500 + 98 * 6500) then raise exception 'total de la salida: %', v_s; end if;
  select description into v_desc from customer_charge_items i join customer_charges ch on ch.id = i.charge_id
  where ch.customer_id = '00000000-0000-0000-0000-0000000d2955' and i.quantity = 106.4;
  if v_desc not like 'Media res n° 1 · compra %· tropa 812 · garrón 45' then raise exception 'renglón: %', v_desc; end if;
  if (select count(*) from frigo_medias where dt_id = v_dt.id and salida_id is null) <> 1 then raise exception 'no quedó 1 en cámara'; end if;

  -- Con medias vendidas no se anula la compra.
  begin
    perform public.frigo_void_compra(v_dt.id, 'Error');
    raise exception 'anuló una compra con medias vendidas';
  exception when raise_exception then if sqlerrm = 'anuló una compra con medias vendidas' then raise; end if;
  end;

  insert into t295 values ('dt', v_dt.id), ('purchase', v_p.id), ('salida', (v_s->>'id')::uuid);
end $$;

-- Desde Compras no se anula ni se cambia el renglón; los impuestos sí.
do $$
begin
  begin
    perform public.void_purchase((select v from t295 where k = 'purchase'));
    raise exception 'anuló desde Compras';
  exception when raise_exception then if sqlerrm = 'anuló desde Compras' then raise; end if;
  end;
end $$;
reset role;
do $$
begin
  begin
    update purchase_items set quantity = 1 where purchase_id = (select v from t295 where k = 'purchase');
    raise exception 'cambió el renglón desde Compras';
  exception when raise_exception then if sqlerrm = 'cambió el renglón desde Compras' then raise; end if;
  end;
  update purchases set tax_amount = 30000, total = total + 9000 where id = (select v from t295 where k = 'purchase');
end $$;

-- Anulando la salida, la compra sí se anula: saca las medias y la deuda.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2953', true);
do $$
begin
  perform public.frigo_void_salida((select v from t295 where k = 'salida'), 'Devolvió');
  perform public.frigo_void_compra((select v from t295 where k = 'dt'), 'Se cargó mal');
  if exists (select 1 from frigo_dts where id = (select v from t295 where k = 'dt')) then raise exception 'quedó el DT de la compra'; end if;
  if exists (select 1 from frigo_medias where tropa = 812 or (tropa = 0)) then raise exception 'quedaron medias de la compra'; end if;
  if (select status from purchases where id = (select v from t295 where k = 'purchase')) <> 'voided' then raise exception 'la compra no quedó anulada'; end if;
  if (select count(*) from frigo_medias) <> 2 then raise exception 'tocó las medias de la faena'; end if;
end $$;

reset role;
select 'ok 295_frigo_compra_gancho';
rollback;
