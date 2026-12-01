-- Pruebas de la migración 248 (Frigorífico: costo de la hacienda, faena a terceros y subproductos). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2331', 'Frigo 233', 92331, 'full', '{frigorifico,sistema_frigorifico}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2332', '00000000-0000-0000-0000-0000000d2331', 'Planta');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2333', 'duenio@frigo233');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2333', '00000000-0000-0000-0000-0000000d2331', '00000000-0000-0000-0000-0000000d2332', 'Dueño', 'owner');
-- A: dueño de hacienda (faena a terceros). B: carnicería que compra.
insert into customers (id, company_id, branch_id, name, number) values
  ('00000000-0000-0000-0000-0000000d2334', '00000000-0000-0000-0000-0000000d2331', '00000000-0000-0000-0000-0000000d2332', 'Estancia A', 1),
  ('00000000-0000-0000-0000-0000000d2335', '00000000-0000-0000-0000-0000000d2331', '00000000-0000-0000-0000-0000000d2332', 'Carnicería B', 2);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2333', true);

create temp table t233 (k text primary key, v uuid) on commit drop;
grant all on t233 to authenticated;

do $$
declare
  v_cam uuid;
  v_own uuid;
  v_third uuid;
  v_dt public.frigo_dts%rowtype;
  v_own_medias uuid[];
  v_third_medias uuid[];
  v_r jsonb;
  v_bp uuid;
begin
  v_cam := public.frigo_save_camara(null, 1, 'Cámara 1', null, true);

  -- Hacienda propia, 2 animales, con costo.
  v_own := public.frigo_create_dt('00000000-0000-0000-0000-0000000d2332', 'DT-1', current_date, 'Productor X', null, null, 'Novillo', 2, null);
  perform public.frigo_save_dt_costs(v_own, 900, 'vivo', 2000, 3, 50000, 10000);
  select * into v_dt from frigo_dts where id = v_own;
  if v_dt.live_kg <> 900 or v_dt.price_basis <> 'vivo' or v_dt.price <> 2000 or v_dt.commission_pct <> 3 or v_dt.freight <> 50000 then
    raise exception 'no se guardó el costo: %', to_jsonb(v_dt);
  end if;
  begin
    perform public.frigo_save_dt_costs(v_own, null, 'vivo', 2000, 0, 0, 0);
    raise exception 'aceptó precio por kilo vivo sin kilos vivos';
  exception when raise_exception then if sqlerrm = 'aceptó precio por kilo vivo sin kilos vivos' then raise; end if;
  end;
  perform public.frigo_slaughter(v_own, 101, current_date, jsonb_build_array(
    jsonb_build_object('kg', 120, 'camara_id', v_cam), jsonb_build_object('kg', 121, 'camara_id', v_cam),
    jsonb_build_object('kg', 118, 'camara_id', v_cam), jsonb_build_object('kg', 119, 'camara_id', v_cam)));
  select array_agg(id order by garron) into v_own_medias from frigo_medias where dt_id = v_own;

  -- Hacienda de un cliente (faena a terceros), 1 animal, servicio por cabeza.
  v_third := public.frigo_create_dt('00000000-0000-0000-0000-0000000d2332', 'DT-2', current_date, 'Estancia A', null, null, 'Vaca', 1, null);
  perform public.frigo_set_dt_owner(v_third, '00000000-0000-0000-0000-0000000d2334', 'cabeza', 45000);
  begin
    perform public.frigo_save_dt_costs(v_third, 450, 'vivo', 2000, 0, 0, 0);
    raise exception 'le puso costo de compra a hacienda de terceros';
  exception when raise_exception then if sqlerrm = 'le puso costo de compra a hacienda de terceros' then raise; end if;
  end;
  begin
    perform public.frigo_charge_service(v_third);
    raise exception 'cobró el servicio antes de faenar';
  exception when raise_exception then if sqlerrm = 'cobró el servicio antes de faenar' then raise; end if;
  end;
  perform public.frigo_slaughter(v_third, 102, current_date, jsonb_build_array(
    jsonb_build_object('kg', 100, 'camara_id', v_cam), jsonb_build_object('kg', 101, 'camara_id', v_cam)));
  select array_agg(id order by garron) into v_third_medias from frigo_medias where dt_id = v_third;

  v_r := public.frigo_charge_service(v_third);
  if (v_r->>'amount')::numeric <> 45000 then raise exception 'el servicio no dio 45.000: %', v_r; end if;
  if (select amount from customer_charges where customer_id = '00000000-0000-0000-0000-0000000d2334') <> 45000 then
    raise exception 'el servicio no fue a la cuenta corriente del dueño';
  end if;
  begin
    perform public.frigo_charge_service(v_third);
    raise exception 'cobró el servicio dos veces';
  exception when raise_exception then if sqlerrm = 'cobró el servicio dos veces' then raise; end if;
  end;

  -- Las medias de terceros solo salen hacia su dueño y no se mezclan con las propias.
  begin
    perform public.frigo_create_salida('00000000-0000-0000-0000-0000000d2332', current_date, 'cliente', '00000000-0000-0000-0000-0000000d2335',
                                       null, null, 5000, v_third_medias, null);
    raise exception 'vendió medias de terceros a otro cliente';
  exception when raise_exception then if sqlerrm = 'vendió medias de terceros a otro cliente' then raise; end if;
  end;
  begin
    perform public.frigo_create_salida('00000000-0000-0000-0000-0000000d2332', current_date, 'cliente', '00000000-0000-0000-0000-0000000d2334',
                                       null, null, 0, array[v_third_medias[1], v_own_medias[1]], null);
    raise exception 'mezcló medias propias y de terceros';
  exception when raise_exception then if sqlerrm = 'mezcló medias propias y de terceros' then raise; end if;
  end;
  v_r := public.frigo_create_salida('00000000-0000-0000-0000-0000000d2332', current_date, 'cliente', '00000000-0000-0000-0000-0000000d2334',
                                    null, null, 0, v_third_medias, null);
  if (v_r->>'total')::numeric <> 0 then raise exception 'la entrega al dueño cobró la carne: %', v_r; end if;
  if (select count(*) from customer_charges where customer_id = '00000000-0000-0000-0000-0000000d2334') <> 1 then
    raise exception 'la entrega al dueño agregó una entrega a su cuenta';
  end if;
  begin
    perform public.frigo_set_dt_owner(v_third, null, null, null);
    raise exception 'cambió el dueño con el servicio cobrado';
  exception when raise_exception then if sqlerrm = 'cambió el dueño con el servicio cobrado' then raise; end if;
  end;

  -- Lo propio se sigue vendiendo como siempre (precio obligatorio).
  begin
    perform public.frigo_create_salida('00000000-0000-0000-0000-0000000d2332', current_date, 'cliente', '00000000-0000-0000-0000-0000000d2335',
                                       null, null, 0, v_own_medias[1:2], null);
    raise exception 'vendió hacienda propia sin precio';
  exception when raise_exception then if sqlerrm = 'vendió hacienda propia sin precio' then raise; end if;
  end;
  v_r := public.frigo_create_salida('00000000-0000-0000-0000-0000000d2332', current_date, 'cliente', '00000000-0000-0000-0000-0000000d2335',
                                    null, null, 5000, v_own_medias[1:2], null);
  if (v_r->>'total')::numeric <> 1205000 then raise exception 'la venta no dio 241 kg x 5.000: %', v_r; end if;

  -- Subproductos: sin cliente (solo ingreso) y con cliente (va a su cuenta corriente).
  perform public.frigo_add_byproduct(v_own, 'cuero', null, 2, 'u', 40000, null, current_date, null);
  v_bp := public.frigo_add_byproduct(v_own, 'menudencias', null, 35, 'kg', 70000, '00000000-0000-0000-0000-0000000d2335', current_date, null);
  if (select count(*) from customer_charges where customer_id = '00000000-0000-0000-0000-0000000d2335') <> 2 then
    raise exception 'el subproducto no fue a la cuenta corriente';
  end if;
  insert into t233 values ('bp', v_bp), ('third', v_third);
end $$;

-- Desde Clientes no se pueden borrar el servicio ni el subproducto.
reset role;
do $$
begin
  begin
    delete from customer_charges where id = (select service_charge_id from frigo_dts where id = (select v from t233 where k = 'third'));
    raise exception 'borró el servicio de faena desde Clientes';
  exception when raise_exception then if sqlerrm = 'borró el servicio de faena desde Clientes' then raise; end if;
  end;
  begin
    delete from customer_charges where id = (select customer_charge_id from frigo_byproducts where id = (select v from t233 where k = 'bp'));
    raise exception 'borró el subproducto desde Clientes';
  exception when raise_exception then if sqlerrm = 'borró el subproducto desde Clientes' then raise; end if;
  end;
end $$;

-- Anular desde el Frigorífico saca la entrega de la cuenta corriente.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2333', true);
do $$
begin
  perform public.frigo_void_byproduct((select v from t233 where k = 'bp'), 'Se cargó dos veces');
  perform public.frigo_void_service((select v from t233 where k = 'third'));
  if (select count(*) from customer_charges where customer_id = '00000000-0000-0000-0000-0000000d2334') <> 0 then
    raise exception 'quedó el servicio anulado en la cuenta';
  end if;
  if (select count(*) from customer_charges where customer_id = '00000000-0000-0000-0000-0000000d2335') <> 1 then
    raise exception 'quedó el subproducto anulado en la cuenta';
  end if;
  if (select count(*) from frigo_byproducts where voided_at is null) <> 1 then raise exception 'no se ve el subproducto que queda'; end if;
end $$;

reset role;
select 'ok 248_frigorifico_costos_terceros';
rollback;
