-- Auditoría del 02/12/2026, tanda 2 (C-03): el stock deja de sumarse desde el primer movimiento.
--
-- Hasta ahora current_stock era "sum(quantity) de todos los movimientos" y se recalculaba
-- cada vez que se cargaba el catálogo o se vendía algo. Con 55.000 movimientos (la empresa de
-- simulación) ya tarda casi 1 segundo, y crece con cada venta.
--
-- Ahora el saldo de cada producto por local se guarda en stock_balances y se actualiza solo,
-- con un trigger, cada vez que se agrega, cambia o borra un movimiento. Los movimientos
-- siguen siendo la fuente de verdad (no se toca ninguno) y la vista current_stock sigue
-- teniendo las mismas columnas, así que nada de lo que la usa cambia.
--
-- Los triggers son por sentencia: suman todos los movimientos de una misma sentencia y
-- actualizan los saldos en orden de producto, para que dos ventas a la vez no se traben.

create table if not exists public.stock_balances (
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  product_id uuid not null references public.products(id) on delete cascade,
  quantity numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (company_id, branch_id, product_id)
);

alter table public.stock_balances enable row level security;
drop policy if exists stock_balances_select on public.stock_balances;
create policy stock_balances_select on public.stock_balances
  for select using (company_id = (select public.current_company_id()));
revoke all on public.stock_balances from anon, authenticated;
grant select on public.stock_balances to authenticated;

drop trigger if exists zz_accountant_readonly on public.stock_balances;
create trigger zz_accountant_readonly before insert or update or delete on public.stock_balances
  for each statement execute function public.accountant_readonly_guard();

-- Suma una lista de (empresa, local, producto, cantidad) a los saldos.
create or replace function public.stock_balances_apply(p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.stock_balances as sb (company_id, branch_id, product_id, quantity, updated_at)
  select x.company_id, x.branch_id, x.product_id, sum(x.quantity), now()
  from jsonb_to_recordset(p_rows) as x(company_id uuid, branch_id uuid, product_id uuid, quantity numeric)
  group by x.company_id, x.branch_id, x.product_id
  having sum(x.quantity) <> 0
  order by x.company_id, x.branch_id, x.product_id
  on conflict (company_id, branch_id, product_id)
  do update set quantity = sb.quantity + excluded.quantity, updated_at = now();
end;
$$;
revoke all on function public.stock_balances_apply(jsonb) from public, anon, authenticated;

create or replace function public.inventory_movements_balance_ins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.stock_balances_apply(
    (select coalesce(jsonb_agg(jsonb_build_object('company_id', company_id, 'branch_id', branch_id,
       'product_id', product_id, 'quantity', quantity)), '[]'::jsonb) from new_rows));
  return null;
end;
$$;

create or replace function public.inventory_movements_balance_del()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.stock_balances_apply(
    (select coalesce(jsonb_agg(jsonb_build_object('company_id', company_id, 'branch_id', branch_id,
       'product_id', product_id, 'quantity', -quantity)), '[]'::jsonb) from old_rows));
  return null;
end;
$$;

create or replace function public.inventory_movements_balance_upd()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.stock_balances_apply(
    (select coalesce(jsonb_agg(r), '[]'::jsonb) from (
       select company_id, branch_id, product_id, -quantity as quantity from old_rows
       union all
       select company_id, branch_id, product_id, quantity from new_rows) r));
  return null;
end;
$$;

revoke all on function public.inventory_movements_balance_ins() from public, anon, authenticated;
revoke all on function public.inventory_movements_balance_del() from public, anon, authenticated;
revoke all on function public.inventory_movements_balance_upd() from public, anon, authenticated;

-- El saldo se arma en la misma sentencia que crea los triggers, con la tabla trabada para que no
-- entre ningún movimiento entre la suma inicial y el primer trigger.
do $$
begin
  lock table public.inventory_movements in share row exclusive mode;

  drop trigger if exists stock_balance_ins on public.inventory_movements;
  drop trigger if exists stock_balance_del on public.inventory_movements;
  drop trigger if exists stock_balance_upd on public.inventory_movements;
  create trigger stock_balance_ins after insert on public.inventory_movements
    referencing new table as new_rows for each statement execute function public.inventory_movements_balance_ins();
  create trigger stock_balance_del after delete on public.inventory_movements
    referencing old table as old_rows for each statement execute function public.inventory_movements_balance_del();
  create trigger stock_balance_upd after update on public.inventory_movements
    referencing old table as old_rows new table as new_rows for each statement execute function public.inventory_movements_balance_upd();

  delete from public.stock_balances;
  insert into public.stock_balances (company_id, branch_id, product_id, quantity)
  select company_id, branch_id, product_id, sum(quantity)
  from public.inventory_movements
  group by company_id, branch_id, product_id;
end $$;

-- Misma vista, mismas columnas: ahora lee el saldo guardado.
create or replace view public.current_stock as
select company_id, branch_id, product_id, quantity
from public.stock_balances
where company_id = (select public.current_company_id());

revoke all on public.current_stock from anon;
revoke all on public.current_stock from authenticated;
grant select on public.current_stock to authenticated;

analyze public.stock_balances;

insert into public.schema_migrations (version) values ('272_stock_saldo_guardado') on conflict do nothing;
