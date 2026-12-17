-- Pruebas de la migración 288: sales_by_product no le da el costo al encargado ni a solo lectura. Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan) values
  ('00000000-0000-0000-0000-0000000e2161', 'Carnicería 216', 99261, 'full');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e216a', '00000000-0000-0000-0000-0000000e2161', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000e2165', 'duenio@216'), ('00000000-0000-0000-0000-0000000e2166', 'encargado@216'),
  ('00000000-0000-0000-0000-0000000e2167', 'lectura@216'), ('00000000-0000-0000-0000-0000000e2168', 'admin@216');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2165', '00000000-0000-0000-0000-0000000e2161', '00000000-0000-0000-0000-0000000e216a', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000e2166', '00000000-0000-0000-0000-0000000e2161', '00000000-0000-0000-0000-0000000e216a', 'Encargado', 'manager'),
  ('00000000-0000-0000-0000-0000000e2167', '00000000-0000-0000-0000-0000000e2161', '00000000-0000-0000-0000-0000000e216a', 'Lectura', 'readonly'),
  ('00000000-0000-0000-0000-0000000e2168', '00000000-0000-0000-0000-0000000e2161', '00000000-0000-0000-0000-0000000e216a', 'Admin', 'admin');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000e2170', '00000000-0000-0000-0000-0000000e2161', '1', 'Asado', 'kg', 9000, 16500);
insert into pos_sales (id, company_id, branch_id, total, created_by) values
  ('00000000-0000-0000-0000-0000000e2180', '00000000-0000-0000-0000-0000000e2161', '00000000-0000-0000-0000-0000000e216a', 33000, '00000000-0000-0000-0000-0000000e2165');
insert into pos_sale_items (sale_id, product_id, quantity, unit_price, line_total, unit_cost) values
  ('00000000-0000-0000-0000-0000000e2180', '00000000-0000-0000-0000-0000000e2170', 2, 16500, 33000, 9000);

set local role authenticated;

do $$
declare
  v_user text;
  r record;
begin
  -- Dueño y administrador: ven el costo (2 kg × 9.000).
  foreach v_user in array array['00000000-0000-0000-0000-0000000e2165', '00000000-0000-0000-0000-0000000e2168'] loop
    perform set_config('request.jwt.claim.sub', v_user, true);
    select * into r from public.sales_by_product('00000000-0000-0000-0000-0000000e216a', now() - interval '1 day', now() + interval '1 day');
    if r.amount <> 33000 or r.cost is distinct from 18000 then
      raise exception 'dueño/admin: esperaba importe 33000 y costo 18000, dio % y %', r.amount, r.cost;
    end if;
  end loop;

  -- Encargado y solo lectura: ven lo vendido, pero no el costo.
  foreach v_user in array array['00000000-0000-0000-0000-0000000e2166', '00000000-0000-0000-0000-0000000e2167'] loop
    perform set_config('request.jwt.claim.sub', v_user, true);
    select * into r from public.sales_by_product('00000000-0000-0000-0000-0000000e216a', now() - interval '1 day', now() + interval '1 day');
    if r.amount <> 33000 or r.quantity <> 2 then
      raise exception 'encargado/lectura: esperaba ver lo vendido (33000, 2 kg), dio % y %', r.amount, r.quantity;
    end if;
    if r.cost is not null or r.estimated_cost_lines <> 0 or r.missing_cost_lines <> 0 then
      raise exception 'encargado/lectura: no tendría que recibir costo, recibió %', r.cost;
    end if;
  end loop;
end $$;

rollback;
