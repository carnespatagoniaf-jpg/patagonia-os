-- Pruebas de la migración 251 (Fiambrería: piezas y su merma). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2511', 'Fiambrería 251', 92511, 'full', '{sistema_fiambreria}'),
  ('00000000-0000-0000-0000-0000000d2512', 'Carnicería 251', 92512, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2513', '00000000-0000-0000-0000-0000000d2511', 'Local'),
  ('00000000-0000-0000-0000-0000000d2514', '00000000-0000-0000-0000-0000000d2512', 'Local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2515', 'cajera@fiambre251'), ('00000000-0000-0000-0000-0000000d2516', 'duenio@carne251');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2515', '00000000-0000-0000-0000-0000000d2511', '00000000-0000-0000-0000-0000000d2513', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d2516', '00000000-0000-0000-0000-0000000d2512', '00000000-0000-0000-0000-0000000d2514', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2517', '00000000-0000-0000-0000-0000000d2511', '203', 'Queso pategrás', 'kg', 15000, 24500),
  ('00000000-0000-0000-0000-0000000d2518', '00000000-0000-0000-0000-0000000d2511', '302', 'Pan de campo', 'unit', 1500, 2800);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2511', '00000000-0000-0000-0000-0000000d2513', '00000000-0000-0000-0000-0000000d2517', 'adjustment', 10, 'inicial');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2515', true);
do $$
declare
  v_a uuid;
  v_b uuid;
  v_r jsonb;
begin
  begin
    perform public.fiambre_piece_open('00000000-0000-0000-0000-0000000d2513', '00000000-0000-0000-0000-0000000d2518', 1, null);
    raise exception 'abrió una pieza de un producto por unidad';
  exception when raise_exception then if sqlerrm = 'abrió una pieza de un producto por unidad' then raise; end if;
  end;

  v_a := public.fiambre_piece_open('00000000-0000-0000-0000-0000000d2513', '00000000-0000-0000-0000-0000000d2517', 4.2, 'Horma 1');
  if (select count(*) from fiambre_pieces where status = 'abierta') <> 1 then raise exception 'la cajera no ve su pieza abierta'; end if;
  if (select unit_cost from fiambre_pieces where id = v_a) <> 15000 then raise exception 'no guardó el costo de la pieza'; end if;

  begin
    perform public.fiambre_piece_close(v_a, 5, null);
    raise exception 'aceptó más merma que la pieza';
  exception when raise_exception then if sqlerrm = 'aceptó más merma que la pieza' then raise; end if;
  end;

  v_r := public.fiambre_piece_close(v_a, 0.3, null);
  if (v_r->>'yield')::numeric <> 0.9286 then raise exception 'el rendimiento no dio 3,9 / 4,2: %', v_r; end if;
  if (select stock_waste_id from fiambre_pieces where id = v_a) is null then raise exception 'la merma no fue decomiso'; end if;
  begin
    perform public.fiambre_piece_close(v_a, 0.1, null);
    raise exception 'terminó dos veces';
  exception when raise_exception then if sqlerrm = 'terminó dos veces' then raise; end if;
  end;

  -- Sin merma: rendimiento 100 %, sin decomiso.
  v_b := public.fiambre_piece_open('00000000-0000-0000-0000-0000000d2513', '00000000-0000-0000-0000-0000000d2517', 2, null);
  v_r := public.fiambre_piece_close(v_b, 0, null);
  if (v_r->>'yield')::numeric <> 1 or (select stock_waste_id from fiambre_pieces where id = v_b) is not null then raise exception 'merma 0 mal: %', v_r; end if;

  -- Anular una abierta.
  v_b := public.fiambre_piece_open('00000000-0000-0000-0000-0000000d2513', '00000000-0000-0000-0000-0000000d2517', 3, null);
  perform public.fiambre_piece_void(v_b, 'Me equivoqué de producto');
  if (select status from fiambre_pieces where id = v_b) <> 'anulada' then raise exception 'no se anuló'; end if;
end $$;

-- El stock bajó solo la merma (10 − 0,3).
reset role;
do $$
begin
  if (select sum(quantity) from inventory_movements where product_id = '00000000-0000-0000-0000-0000000d2517') <> 9.7 then
    raise exception 'el stock no bajó la merma';
  end if;
end $$;

-- Una empresa sin el sistema Fiambrería no usa piezas.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2516', true);
do $$
begin
  begin
    perform public.fiambre_piece_open('00000000-0000-0000-0000-0000000d2514', '00000000-0000-0000-0000-0000000d2517', 1, null);
    raise exception 'una carnicería abrió piezas';
  exception when raise_exception then if sqlerrm = 'una carnicería abrió piezas' then raise; end if;
  end;
  if public.fiambreria_enabled() then raise exception 'piezas prendidas sin el sistema'; end if;
end $$;

reset role;
select 'ok 251_fiambreria_piezas';
rollback;
