-- Pruebas de la migración 262 (precios programados). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2621', 'Súper 262', 92621, 'full', '{sistema_supermercado}'),
  ('00000000-0000-0000-0000-0000000d2631', 'Otra 262', 92631, 'full', '{}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2622', '00000000-0000-0000-0000-0000000d2621', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2623', 'duenio@super262'),
  ('00000000-0000-0000-0000-0000000d2629', 'cajera@super262');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2623', '00000000-0000-0000-0000-0000000d2621', '00000000-0000-0000-0000-0000000d2622', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2629', '00000000-0000-0000-0000-0000000d2621', '00000000-0000-0000-0000-0000000d2622', 'Cajera', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2624', '00000000-0000-0000-0000-0000000d2621', '1', 'Leche', 'unit', 600, 900),
  ('00000000-0000-0000-0000-0000000d2625', '00000000-0000-0000-0000-0000000d2621', '2', 'Yerba', 'unit', 1500, 2200),
  ('00000000-0000-0000-0000-0000000d2635', '00000000-0000-0000-0000-0000000d2631', '1', 'Ajeno', 'unit', 100, 200);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2623', true);

do $$
declare
  v_hoy uuid;
  v_futuro uuid;
  v_cancel uuid;
begin
  -- Fecha pasada y producto de otra empresa: no.
  begin
    perform public.schedule_price_batch('x', public.today_ar() - 1, '[{"product_id":"00000000-0000-0000-0000-0000000d2624","price_retail":1000}]');
    raise exception 'aceptó fecha pasada';
  exception when raise_exception then if sqlerrm = 'aceptó fecha pasada' then raise; end if;
  end;
  begin
    perform public.schedule_price_batch('x', public.today_ar() + 1, '[{"product_id":"00000000-0000-0000-0000-0000000d2635","price_retail":1}]');
    raise exception 'aceptó producto ajeno';
  exception when raise_exception then if sqlerrm = 'aceptó producto ajeno' then raise; end if;
  end;

  -- Uno para hoy, uno para dentro de 7 días, uno que se cancela.
  v_hoy := public.schedule_price_batch('Aumento hoy', public.today_ar(), '[{"product_id":"00000000-0000-0000-0000-0000000d2624","price_retail":1000,"cost":650}]');
  v_futuro := public.schedule_price_batch('', public.today_ar() + 7, '[{"product_id":"00000000-0000-0000-0000-0000000d2625","price_retail":2500}]');
  v_cancel := public.schedule_price_batch('Se cancela', public.today_ar(), '[{"product_id":"00000000-0000-0000-0000-0000000d2625","price_retail":9999}]');
  if (select price_retail from products_price_list where id = '00000000-0000-0000-0000-0000000d2624') <> 900 then raise exception 'cambió antes de tiempo'; end if;
  if (select name from scheduled_price_batches where id = v_futuro) not like 'Cambio de precios del %' then raise exception 'sin nombre por defecto'; end if;

  perform public.close_price_batch(v_cancel, 'cancelar');
  -- Aplicar los vencidos de mi empresa: solo el de hoy.
  if public.apply_my_due_price_batches() <> 1 then raise exception 'no aplicó el de hoy'; end if;
  if (select price_retail from products_price_list where id = '00000000-0000-0000-0000-0000000d2624') <> 1000 then raise exception 'precio no aplicado'; end if;
  if (select price_retail from products_price_list where id = '00000000-0000-0000-0000-0000000d2625') <> 2200 then raise exception 'aplicó el futuro o el cancelado'; end if;
  if (select status from scheduled_price_batches where id = v_hoy) <> 'aplicado' then raise exception 'no quedó aplicado'; end if;
  if public.apply_my_due_price_batches() <> 0 then raise exception 'aplicó dos veces'; end if;

  -- "Aplicar ya" el futuro.
  perform public.close_price_batch(v_futuro, 'aplicar');
  if (select price_retail from products_price_list where id = '00000000-0000-0000-0000-0000000d2625') <> 2500 then raise exception 'aplicar ya no anduvo'; end if;
  begin
    perform public.close_price_batch(v_futuro, 'cancelar');
    raise exception 'canceló uno aplicado';
  exception when raise_exception then if sqlerrm = 'canceló uno aplicado' then raise; end if;
  end;
  if not exists (select 1 from audit_log where entity_id = v_hoy::text and action = 'product.bulk_price_update') then raise exception 'no auditó'; end if;
end $$;

-- La cajera: no programa ni ve los precios del detalle; sí ve los lotes.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2629', true);
do $$
begin
  begin
    perform public.schedule_price_batch('x', public.today_ar() + 1, '[{"product_id":"00000000-0000-0000-0000-0000000d2624","price_retail":1}]');
    raise exception 'la cajera programó';
  exception when raise_exception then if sqlerrm = 'la cajera programó' then raise; end if;
  end;
  if (select count(*) from scheduled_price_items) <> 0 then raise exception 'la cajera ve el detalle con costos'; end if;
  if (select count(*) from scheduled_price_batches) <> 3 then raise exception 'la cajera no ve los lotes'; end if;
end $$;

-- La tarea programada (interna) aplica los vencidos de todas las empresas.
reset role;
do $$
begin
  if (select cost from products where id = '00000000-0000-0000-0000-0000000d2624') <> 650 then raise exception 'costo no aplicado'; end if;
end $$;
do $$
declare
  v uuid;
begin
  insert into scheduled_price_batches (company_id, name, apply_on, status) values ('00000000-0000-0000-0000-0000000d2621', 'Viejo', public.today_ar() - 2, 'pendiente') returning id into v;
  insert into scheduled_price_items (batch_id, company_id, product_id, price_retail) values (v, '00000000-0000-0000-0000-0000000d2621', '00000000-0000-0000-0000-0000000d2625', 3000);
  perform public.apply_due_price_batches();
  if (select price_retail from products_price_list where id = '00000000-0000-0000-0000-0000000d2625') <> 3000 then raise exception 'la tarea no aplicó'; end if;
end $$;

select 'ok 262_super_precios_programados';
rollback;
