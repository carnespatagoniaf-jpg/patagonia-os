-- Pruebas de la migración 252 (Sistema Supermercado: códigos de barras por producto). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

do $$
declare v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_supermercado''' in v_def) = 0 then raise exception 'set_company_feature no acepta sistema_supermercado'; end if;
  if position('''sistema_fiambreria''' in v_def) = 0 then raise exception 'se perdieron claves de la lista'; end if;
end $$;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2521', 'Súper 252', 92521, 'full', '{sistema_supermercado}'),
  ('00000000-0000-0000-0000-0000000d2522', 'Otro 252', 92522, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2523', '00000000-0000-0000-0000-0000000d2521', 'Sucursal 1'),
  ('00000000-0000-0000-0000-0000000d2524', '00000000-0000-0000-0000-0000000d2522', 'Única');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2525', 'encargado@super252'), ('00000000-0000-0000-0000-0000000d2526', 'cajera@super252'),
  ('00000000-0000-0000-0000-0000000d2527', 'duenio@otro252');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2525', '00000000-0000-0000-0000-0000000d2521', '00000000-0000-0000-0000-0000000d2523', 'Encargado', 'manager'),
  ('00000000-0000-0000-0000-0000000d2526', '00000000-0000-0000-0000-0000000d2521', '00000000-0000-0000-0000-0000000d2523', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d2527', '00000000-0000-0000-0000-0000000d2522', '00000000-0000-0000-0000-0000000d2524', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2528', '00000000-0000-0000-0000-0000000d2521', '1001', 'Leche entera 1 L', 'unit', 900, 1400),
  ('00000000-0000-0000-0000-0000000d2529', '00000000-0000-0000-0000-0000000d2521', '7790001112223', 'Yerba 1 kg', 'unit', 3000, 4500);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2525', true);
do $$
declare v jsonb;
begin
  perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2528', '7790080000011', 1, false);
  perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2528', '17790080000018', 12, false); -- caja de 12
  if (select count(*) from product_barcodes) <> 2 then raise exception 'no se cargaron los dos códigos'; end if;
  -- Volver a cargar el mismo código actualiza las unidades, no duplica.
  perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2528', '17790080000018', 6, false);
  if (select units from product_barcodes where barcode = '17790080000018') <> 6 then raise exception 'no actualizó las unidades'; end if;

  begin
    perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2528', 'abc', 1, false);
    raise exception 'aceptó un código con letras';
  exception when raise_exception then if sqlerrm = 'aceptó un código con letras' then raise; end if;
  end;
  -- El código interno de otro producto no se puede usar.
  begin
    perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2528', '7790001112223', 1, false);
    raise exception 'usó el código interno de otro producto';
  exception when raise_exception then if sqlerrm = 'usó el código interno de otro producto' then raise; end if;
  end;
  -- Un código de otro producto: avisa, y con p_move lo pasa.
  begin
    perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2529', '7790080000011', 1, false);
    raise exception 'dejó un código en dos productos';
  exception when raise_exception then if sqlerrm = 'dejó un código en dos productos' then raise; end if;
  end;
  perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2529', '7790080000011', 1, true);
  if (select product_id from product_barcodes where barcode = '7790080000011') <> '00000000-0000-0000-0000-0000000d2529' then
    raise exception 'no pasó el código al otro producto';
  end if;
  perform public.remove_product_barcode('7790080000011');
  if exists (select 1 from product_barcodes where barcode = '7790080000011') then raise exception 'no se borró'; end if;

  -- Importar: agrega los nuevos, no pisa los de otro producto y descarta los inválidos.
  v := public.import_product_barcodes(jsonb_build_array(
    jsonb_build_object('code', '1001', 'barcode', '7790080000042'),
    jsonb_build_object('code', '1001', 'barcode', '17790080000018'),
    jsonb_build_object('code', '7790001112223', 'barcode', '17790080000018'),
    jsonb_build_object('code', 'no-existe', 'barcode', '7790080000059'),
    jsonb_build_object('code', '1001', 'barcode', '12ab')));
  if v <> '{"added": 1, "same": 1, "taken": 1, "invalid": 2}'::jsonb then raise exception 'importar dio %', v; end if;
end $$;

-- La cajera los lee (para la caja) pero no los carga.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2526', true);
do $$
begin
  if (select count(*) from product_barcodes) <> 2 then raise exception 'la cajera no ve los códigos'; end if;
  begin
    perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2528', '7790080000028', 1, false);
    raise exception 'la cajera cargó un código';
  exception when raise_exception then if sqlerrm = 'la cajera cargó un código' then raise; end if;
  end;
end $$;

-- Otra empresa no ve ni toca los códigos del súper.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2527', true);
do $$
begin
  if (select count(*) from product_barcodes) <> 0 then raise exception 'otra empresa ve los códigos'; end if;
  begin
    perform public.set_product_barcode('00000000-0000-0000-0000-0000000d2528', '7790080000035', 1, false);
    raise exception 'otra empresa cargó un código';
  exception when raise_exception then if sqlerrm = 'otra empresa cargó un código' then raise; end if;
  end;
end $$;

reset role;
select 'ok 252_sistema_supermercado';
rollback;
