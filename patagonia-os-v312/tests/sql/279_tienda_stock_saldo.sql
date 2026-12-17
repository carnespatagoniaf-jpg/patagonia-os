-- Pruebas de la migración 279 (la tienda online lee el saldo guardado). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000e2791', 'Súper 279', 92791, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e2792', '00000000-0000-0000-0000-0000000e2791', 'Centro'),
  ('00000000-0000-0000-0000-0000000e2799', '00000000-0000-0000-0000-0000000e2791', 'Norte');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000e2793', 'duenio@super279');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2793', '00000000-0000-0000-0000-0000000e2791', '00000000-0000-0000-0000-0000000e2792', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail, sell_online) values
  ('00000000-0000-0000-0000-0000000e2795', '00000000-0000-0000-0000-0000000e2791', '1', 'Yerba', 'unit', 1500, 2000, true),
  ('00000000-0000-0000-0000-0000000e2796', '00000000-0000-0000-0000-0000000e2791', '2', 'Asado', 'kg', 8000, 12000, true);
-- Centro: 50 - 3 de yerba y 10,5 - 2,25 de asado. Norte (otro local) no cuenta.
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000e2791', '00000000-0000-0000-0000-0000000e2792', '00000000-0000-0000-0000-0000000e2795', 'adjustment', 50, 'Inicial'),
  ('00000000-0000-0000-0000-0000000e2791', '00000000-0000-0000-0000-0000000e2792', '00000000-0000-0000-0000-0000000e2795', 'sale', -3, 'Venta'),
  ('00000000-0000-0000-0000-0000000e2791', '00000000-0000-0000-0000-0000000e2792', '00000000-0000-0000-0000-0000000e2796', 'adjustment', 10.5, 'Inicial'),
  ('00000000-0000-0000-0000-0000000e2791', '00000000-0000-0000-0000-0000000e2792', '00000000-0000-0000-0000-0000000e2796', 'sale', -2.25, 'Venta'),
  ('00000000-0000-0000-0000-0000000e2791', '00000000-0000-0000-0000-0000000e2799', '00000000-0000-0000-0000-0000000e2795', 'adjustment', 999, 'Otro local');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2793', true);
do $$
begin
  perform public.save_online_store('super-279', 'Súper 279', true, '00000000-0000-0000-0000-0000000e2792', true, true, 1000, null, 0, null, null, null, null, true);
end;
$$;
reset role;

set local role anon;
do $$
declare
  v_products jsonb := public.store_public('super-279')->'products';
  v_yerba jsonb;
  v_asado jsonb;
begin
  select p into v_yerba from jsonb_array_elements(v_products) p where p->>'id' = '00000000-0000-0000-0000-0000000e2795';
  select p into v_asado from jsonb_array_elements(v_products) p where p->>'id' = '00000000-0000-0000-0000-0000000e2796';
  if v_yerba is null or v_asado is null then raise exception 'faltan productos en la tienda: %', v_products; end if;
  if (v_yerba->>'stock')::numeric <> 47 then raise exception 'stock de yerba: %', v_yerba; end if;
  if (v_asado->>'stock')::numeric <> 8.25 then raise exception 'stock de asado: %', v_asado; end if;
end;
$$;
reset role;

rollback;
