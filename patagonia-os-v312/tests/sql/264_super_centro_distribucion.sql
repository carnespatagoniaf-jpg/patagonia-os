-- Pruebas de la migración 264 (centro de distribución). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2641', 'Súper 264', 92641, 'empresa', '{sistema_supermercado}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d264c', '00000000-0000-0000-0000-0000000d2641', 'CD'),
  ('00000000-0000-0000-0000-0000000d264a', '00000000-0000-0000-0000-0000000d2641', 'Local A'),
  ('00000000-0000-0000-0000-0000000d264b', '00000000-0000-0000-0000-0000000d2641', 'Local B');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2643', 'duenio@super264'),
  ('00000000-0000-0000-0000-0000000d2649', 'cajera@super264');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2643', '00000000-0000-0000-0000-0000000d2641', '00000000-0000-0000-0000-0000000d264c', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2649', '00000000-0000-0000-0000-0000000d2641', '00000000-0000-0000-0000-0000000d264a', 'Cajera', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail, min_stock) values
  ('00000000-0000-0000-0000-0000000d2646', '00000000-0000-0000-0000-0000000d2641', '1', 'Leche', 'unit', 600, 900, 10),
  ('00000000-0000-0000-0000-0000000d2647', '00000000-0000-0000-0000-0000000d2641', '2', 'Yerba', 'unit', 1500, 2200, 0),
  ('00000000-0000-0000-0000-0000000d2648', '00000000-0000-0000-0000-0000000d2641', '3', 'Sin nada', 'unit', 1, 2, 0);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2641', '00000000-0000-0000-0000-0000000d264c', '00000000-0000-0000-0000-0000000d2646', 'adjustment', 50, 'CD'),
  ('00000000-0000-0000-0000-0000000d2641', '00000000-0000-0000-0000-0000000d264c', '00000000-0000-0000-0000-0000000d2647', 'adjustment', 5, 'CD'),
  ('00000000-0000-0000-0000-0000000d2641', '00000000-0000-0000-0000-0000000d264a', '00000000-0000-0000-0000-0000000d2646', 'adjustment', 3, 'A');
-- Local B vendió 14 yerbas en los últimos días.
insert into pos_sales (id, company_id, branch_id, total, created_at, created_by) values
  ('00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2641', '00000000-0000-0000-0000-0000000d264b', 30800, now() - interval '3 days', '00000000-0000-0000-0000-0000000d2643');
insert into pos_sale_items (sale_id, product_id, quantity, unit_price, line_total) values
  ('00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2647', 14, 2200, 30800);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2643', true);

do $$
declare
  r record;
  v_n integer;
begin
  perform public.set_distribution_center('00000000-0000-0000-0000-0000000d264c', true);
  if not (select is_distribution_center from branches where id = '00000000-0000-0000-0000-0000000d264c') then raise exception 'no marcó el CD'; end if;

  -- El local A pide 4 leches por su cuenta: cuenta como "en camino".
  perform public.request_branch_transfer('00000000-0000-0000-0000-0000000d264c', '00000000-0000-0000-0000-0000000d264a', null, null,
    '[{"product_id":"00000000-0000-0000-0000-0000000d2646","quantity":4}]');

  select * into r from public.replenishment_data('00000000-0000-0000-0000-0000000d264c', 28)
  where branch_id = '00000000-0000-0000-0000-0000000d264a' and product_id = '00000000-0000-0000-0000-0000000d2646';
  if r.stock <> 3 or r.min_stock <> 10 or r.incoming <> 4 then raise exception 'local A leche: % % %', r.stock, r.min_stock, r.incoming; end if;
  select * into r from public.replenishment_data('00000000-0000-0000-0000-0000000d264c', 28)
  where branch_id = '00000000-0000-0000-0000-0000000d264b' and product_id = '00000000-0000-0000-0000-0000000d2647';
  if r.sold_qty <> 14 or r.sold_last7 <> 14 then raise exception 'local B yerba vendida: % %', r.sold_qty, r.sold_last7; end if;
  select * into r from public.replenishment_data('00000000-0000-0000-0000-0000000d264c', 28)
  where branch_id = '00000000-0000-0000-0000-0000000d264c' and product_id = '00000000-0000-0000-0000-0000000d2646';
  if r.stock <> 50 then raise exception 'stock del CD: %', r.stock; end if;
  -- Sin mínimo, ventas ni nada en camino, no aparece.
  if exists (select 1 from public.replenishment_data('00000000-0000-0000-0000-0000000d264c', 28) where product_id = '00000000-0000-0000-0000-0000000d2648') then
    raise exception 'trajo un producto sin nada que decir';
  end if;

  -- Más de lo que hay en el CD (5 yerbas): no.
  begin
    perform public.create_replenishment('00000000-0000-0000-0000-0000000d264c',
      '[{"branch_id":"00000000-0000-0000-0000-0000000d264b","items":[{"product_id":"00000000-0000-0000-0000-0000000d2647","quantity":6}]}]');
    raise exception 'mandó más de lo que hay';
  exception when raise_exception then if sqlerrm = 'mandó más de lo que hay' then raise; end if;
  end;

  v_n := public.create_replenishment('00000000-0000-0000-0000-0000000d264c', '[
    {"branch_id":"00000000-0000-0000-0000-0000000d264a","items":[{"product_id":"00000000-0000-0000-0000-0000000d2646","quantity":3}]},
    {"branch_id":"00000000-0000-0000-0000-0000000d264b","items":[{"product_id":"00000000-0000-0000-0000-0000000d2646","quantity":10},{"product_id":"00000000-0000-0000-0000-0000000d2647","quantity":5}]}
  ]');
  if v_n <> 2 then raise exception 'armó % envíos', v_n; end if;
  if (select count(*) from branch_transfers where from_branch_id = '00000000-0000-0000-0000-0000000d264c' and status = 'preparando') <> 2 then raise exception 'no quedaron preparando'; end if;
  -- Lo que ya se está preparando cuenta: no quedan yerbas libres en el CD.
  begin
    perform public.create_replenishment('00000000-0000-0000-0000-0000000d264c',
      '[{"branch_id":"00000000-0000-0000-0000-0000000d264a","items":[{"product_id":"00000000-0000-0000-0000-0000000d2647","quantity":1}]}]');
    raise exception 'no contó lo que se está preparando';
  exception when raise_exception then if sqlerrm = 'no contó lo que se está preparando' then raise; end if;
  end;
end $$;

-- La cajera no ve la reposición ni marca el CD.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2649', true);
do $$
begin
  begin
    perform public.replenishment_data('00000000-0000-0000-0000-0000000d264c', 28);
    raise exception 'la cajera vio la reposición';
  exception when raise_exception then if sqlerrm = 'la cajera vio la reposición' then raise; end if;
  end;
  begin
    perform public.set_distribution_center('00000000-0000-0000-0000-0000000d264a', true);
    raise exception 'la cajera marcó el CD';
  exception when raise_exception then if sqlerrm = 'la cajera marcó el CD' then raise; end if;
  end;
end $$;

reset role;
select 'ok 264_super_centro_distribucion';
rollback;
