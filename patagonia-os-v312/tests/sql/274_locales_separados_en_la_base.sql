-- Pruebas de la migración 274 (cada local ve sus ventas y su caja en la base). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan) values
  ('00000000-0000-0000-0000-0000000e2741', 'Cadena 274', 92741, 'empresa');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000e2742', '00000000-0000-0000-0000-0000000e2741', 'Centro'),
  ('00000000-0000-0000-0000-0000000e2743', '00000000-0000-0000-0000-0000000e2741', 'Norte'),
  ('00000000-0000-0000-0000-0000000e2744', '00000000-0000-0000-0000-0000000e2741', 'Sur');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000e2751', 'duenio@c274'), ('00000000-0000-0000-0000-0000000e2752', 'cajera@c274'),
  ('00000000-0000-0000-0000-0000000e2753', 'encargado@c274'), ('00000000-0000-0000-0000-0000000e2754', 'contador@c274'),
  ('00000000-0000-0000-0000-0000000e2755', 'mira@c274');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2751', '00000000-0000-0000-0000-0000000e2741', '00000000-0000-0000-0000-0000000e2742', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000e2752', '00000000-0000-0000-0000-0000000e2741', '00000000-0000-0000-0000-0000000e2742', 'Cajera Centro', 'cashier'),
  ('00000000-0000-0000-0000-0000000e2753', '00000000-0000-0000-0000-0000000e2741', '00000000-0000-0000-0000-0000000e2743', 'Encargado Norte', 'manager'),
  ('00000000-0000-0000-0000-0000000e2754', '00000000-0000-0000-0000-0000000e2741', '00000000-0000-0000-0000-0000000e2742', 'Contador', 'accountant'),
  ('00000000-0000-0000-0000-0000000e2755', '00000000-0000-0000-0000-0000000e2741', '00000000-0000-0000-0000-0000000e2744', 'Solo mira Sur', 'readonly');
-- El encargado de Norte también tiene a cargo Sur.
insert into profile_branches (company_id, profile_id, branch_id) values
  ('00000000-0000-0000-0000-0000000e2741', '00000000-0000-0000-0000-0000000e2753', '00000000-0000-0000-0000-0000000e2744');

-- Un turno en cada local, cargado directo.
do $$
declare
  v_branch uuid;
begin
  foreach v_branch in array array['00000000-0000-0000-0000-0000000e2742', '00000000-0000-0000-0000-0000000e2743', '00000000-0000-0000-0000-0000000e2744']::uuid[] loop
    insert into pos_shifts (company_id, branch_id, opened_by, opening_cash)
    values ('00000000-0000-0000-0000-0000000e2741', v_branch, '00000000-0000-0000-0000-0000000e2751', 0);
  end loop;
end $$;

set local role authenticated;
do $$
declare
  v_user text;
  v_n int;
  v_expected int;
begin
  foreach v_user in array array['e2751:3', 'e2752:1', 'e2753:2', 'e2754:3', 'e2755:1'] loop
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000' || split_part(v_user, ':', 1), true);
    v_expected := split_part(v_user, ':', 2)::int;
    select count(*) into v_n from public.pos_shifts where company_id = '00000000-0000-0000-0000-0000000e2741';
    if v_n <> v_expected then
      raise exception 'Usuario %: ve % turnos, esperaba %', split_part(v_user, ':', 1), v_n, v_expected;
    end if;
  end loop;

  -- La cajera de Centro no ve el turno de Norte aunque lo pida por id.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2752', true);
  select count(*) into v_n from public.pos_shifts where branch_id = '00000000-0000-0000-0000-0000000e2743';
  if v_n <> 0 then raise exception 'La cajera de Centro ve turnos de Norte'; end if;
  perform set_config('request.jwt.claim.sub', '', true);
end $$;
reset role;

-- Todas las tablas de la lista tienen la regla.
do $$
declare
  v_missing text;
begin
  select string_agg(t, ', ') into v_missing
  from unnest(array['pos_sales', 'pos_sale_returns', 'pos_shifts', 'pos_shift_outflows', 'shift_registers',
                    'cash_sessions', 'cash_movements', 'sales']) t
  where to_regclass('public.' || t) is not null
    and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t
                    and p.policyname = t || '_branch_only' and p.permissive = 'RESTRICTIVE');
  if v_missing is not null then raise exception 'Tablas sin la regla por local: %', v_missing; end if;
end $$;

rollback;
