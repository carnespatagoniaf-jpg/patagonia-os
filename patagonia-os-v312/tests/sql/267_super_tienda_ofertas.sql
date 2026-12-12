-- Pruebas de la migración 267 (ofertas y banner de la tienda online). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2691', 'Súper 267', 92691, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2692', '00000000-0000-0000-0000-0000000d2691', 'Centro'),
  ('00000000-0000-0000-0000-0000000d2698', '00000000-0000-0000-0000-0000000d2691', 'Norte');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2693', 'duenio@super267');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2693', '00000000-0000-0000-0000-0000000d2691', '00000000-0000-0000-0000-0000000d2692', 'Dueño', 'owner');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2694', '00000000-0000-0000-0000-0000000d2691', 'Mercado Pago', 'qr');
insert into products (id, company_id, code, name, unit, cost, price_retail, sell_online) values
  ('00000000-0000-0000-0000-0000000d2695', '00000000-0000-0000-0000-0000000d2691', '1', 'Yerba', 'unit', 1500, 2200, true);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2691', '00000000-0000-0000-0000-0000000d2692', '00000000-0000-0000-0000-0000000d2695', 'adjustment', 10, 'Inicial');
insert into promotions (company_id, name, kind, n, m, pct, account_id, product_ids, branch_ids, starts_on, ends_on, active) values
  ('00000000-0000-0000-0000-0000000d2691', '2x1 yerba', 'nxm', 2, 1, null, null, array['00000000-0000-0000-0000-0000000d2695'::uuid], '{}', null, null, true),
  ('00000000-0000-0000-0000-0000000d2691', '10 % con MP', 'payment_pct', null, null, 10, '00000000-0000-0000-0000-0000000d2694', '{}', '{}', null, null, true),
  ('00000000-0000-0000-0000-0000000d2691', 'Solo Norte', 'pct', null, null, 20, null, '{}', array['00000000-0000-0000-0000-0000000d2698'::uuid], null, null, true),
  ('00000000-0000-0000-0000-0000000d2691', 'Vencida', 'pct', null, null, 30, null, '{}', '{}', null, current_date - 10, true),
  ('00000000-0000-0000-0000-0000000d2691', 'Apagada', 'pct', null, null, 40, null, '{}', '{}', null, null, false);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2693', true);
do $$
begin
  begin
    perform public.save_online_store_banner('Ofertas', 'x');
    raise exception 'guardó banner sin tienda';
  exception when raise_exception then if sqlerrm = 'guardó banner sin tienda' then raise; end if;
  end;
  perform public.save_online_store('super-267', 'Súper 267', true, '00000000-0000-0000-0000-0000000d2692', true, false, 0, null, 0, null, null, null, null, true);
  perform public.save_online_store_banner(' Ofertas de la semana ', 'Envío gratis desde $30.000');
  -- Guardar la tienda de nuevo no borra el banner.
  perform public.save_online_store('super-267', 'Súper 267', true, '00000000-0000-0000-0000-0000000d2692', true, true, 1000, null, 0, null, null, null, null, true);
end $$;

reset role;
set local role anon;
do $$
declare
  r jsonb;
begin
  r := public.store_public('super-267');
  if r->'store'->>'banner_title' <> 'Ofertas de la semana' or r->'store'->>'banner_text' <> 'Envío gratis desde $30.000' then raise exception 'banner: %', r->'store'; end if;
  -- Solo el 2x1 y el de Mercado Pago (no la de otra sucursal, la vencida ni la apagada).
  if jsonb_array_length(r->'promotions') <> 2 then raise exception 'ofertas: %', r->'promotions'; end if;
  if not exists (select 1 from jsonb_array_elements(r->'promotions') p where p->>'kind' = 'nxm' and (p->>'n')::int = 2 and (p->>'m')::int = 1) then raise exception 'falta el 2x1'; end if;
  if not exists (select 1 from jsonb_array_elements(r->'promotions') p where p->>'kind' = 'payment_pct' and p->>'account_name' = 'Mercado Pago') then raise exception 'falta la de MP'; end if;
end $$;

reset role;
select 'ok 267_super_tienda_ofertas';
rollback;
