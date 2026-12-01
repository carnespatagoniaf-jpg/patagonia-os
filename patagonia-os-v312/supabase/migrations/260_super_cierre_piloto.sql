-- 260: Supermercado, cierre antes del piloto (planificación del 01/12/2026, semana 1).
--
-- 1) Puntos y devoluciones: una devolución descuenta los puntos que esa compra había sumado, en proporción a lo devuelto
--    (los puntos que sumó × lo que queda de la venta ÷ total de la venta, hacia abajo).
-- 2) Puntos y anulaciones: si se anula una venta con puntos, se deshace todo lo de esa venta (lo sumado vuelve a salir,
--    lo canjeado vuelve al cliente).
-- 3) loyalty_adjust: ajuste a mano (dueño o administrador), con motivo; el saldo nunca queda negativo.
-- 4) Promociones por venta: pos_sale_promotions guarda qué promoción se aplicó en cada venta y cuánto descontó
--    (la caja lo manda después de cobrar, una vez por venta). promotions_report(desde, hasta) suma el uso.

-- Movimientos nuevos del libro de puntos.
alter table public.loyalty_moves drop constraint if exists loyalty_moves_kind_check;
alter table public.loyalty_moves add constraint loyalty_moves_kind_check check (kind in ('earn', 'redeem', 'adjust', 'return', 'void'));
create unique index if not exists loyalty_moves_one_void_per_sale on public.loyalty_moves (sale_id) where kind = 'void';

-- 1) Devoluciones -------------------------------------------------------------------------------------------------------
create or replace function public.loyalty_on_sale_return()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_earn public.loyalty_moves%rowtype;
  v_sale_total numeric;
  v_returned numeric;
  v_already integer;
  v_target integer;
  v_delta integer;
begin
  if coalesce(new.total, 0) <= 0 then return new; end if;
  select * into v_earn from public.loyalty_moves where sale_id = new.sale_id and kind = 'earn';
  if v_earn.id is null then return new; end if;
  select total into v_sale_total from public.pos_sales where id = new.sale_id;
  if coalesce(v_sale_total, 0) <= 0 then return new; end if;
  select coalesce(sum(total), 0) into v_returned from public.pos_sale_returns where sale_id = new.sale_id;
  select coalesce(sum(points), 0) into v_already from public.loyalty_moves where sale_id = new.sale_id and kind = 'return';
  v_target := floor(v_earn.points * greatest(v_sale_total - v_returned, 0) / v_sale_total)::integer;
  v_delta := v_target - (v_earn.points + v_already);
  if v_delta < 0 then
    insert into public.loyalty_moves (company_id, customer_id, sale_id, kind, points, amount, note, created_by)
    values (v_earn.company_id, v_earn.customer_id, new.sale_id, 'return', v_delta, new.total, 'Devolución', auth.uid());
  end if;
  return new;
end;
$$;
-- pos_sale_return guarda la devolución en 0 y después pone el total: se recalcula cuando cambia el total.
drop trigger if exists loyalty_on_sale_return on public.pos_sale_returns;
create trigger loyalty_on_sale_return after insert or update of total on public.pos_sale_returns for each row execute function public.loyalty_on_sale_return();

-- 2) Anulaciones --------------------------------------------------------------------------------------------------------
create or replace function public.loyalty_on_sale_void()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_net integer;
  v_customer uuid;
begin
  if old.voided_at is not null or new.voided_at is null then return new; end if;
  select coalesce(sum(points), 0), max(customer_id::text)::uuid into v_net, v_customer
  from public.loyalty_moves where sale_id = new.id and kind <> 'void';
  if v_customer is null or v_net = 0 then return new; end if;
  insert into public.loyalty_moves (company_id, customer_id, sale_id, kind, points, amount, note, created_by)
  values (new.company_id, v_customer, new.id, 'void', -v_net, 0, 'Venta anulada', auth.uid())
  on conflict do nothing;
  return new;
end;
$$;
drop trigger if exists loyalty_on_sale_void on public.pos_sales;
create trigger loyalty_on_sale_void after update of voided_at on public.pos_sales for each row execute function public.loyalty_on_sale_void();

-- 3) Ajuste a mano ------------------------------------------------------------------------------------------------------
create or replace function public.loyalty_adjust(p_customer_id uuid, p_points integer, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_balance integer;
  v_note text := btrim(coalesce(p_note, ''));
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if coalesce(p_points, 0) = 0 then raise exception 'Poné cuántos puntos sumar o restar'; end if;
  if length(v_note) < 3 then raise exception 'Escribí el motivo del ajuste'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id and company_id = v_company) then raise exception 'Cliente inválido'; end if;
  perform pg_advisory_xact_lock(hashtext('loyalty:' || p_customer_id::text));
  select coalesce(sum(points), 0) into v_balance from public.loyalty_moves where customer_id = p_customer_id;
  if v_balance + p_points < 0 then raise exception 'El cliente tiene % puntos: no se pueden restar %', v_balance, -p_points; end if;
  insert into public.loyalty_moves (company_id, customer_id, kind, points, note, created_by)
  values (v_company, p_customer_id, 'adjust', p_points, left(v_note, 200), auth.uid());
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, auth.uid(), 'loyalty.adjust', 'customer', p_customer_id::text, jsonb_build_object('points', p_points, 'note', v_note));
  return jsonb_build_object('balance', v_balance + p_points);
end;
$$;
revoke all on function public.loyalty_adjust(uuid, integer, text) from public, anon;
grant execute on function public.loyalty_adjust(uuid, integer, text) to authenticated;

-- 4) Promociones por venta ----------------------------------------------------------------------------------------------
create table if not exists public.pos_sale_promotions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  sale_id uuid not null references public.pos_sales(id) on delete cascade,
  promotion_id uuid not null references public.promotions(id),
  amount numeric(14,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  unique (sale_id, promotion_id)
);
create index if not exists pos_sale_promotions_promo on public.pos_sale_promotions (company_id, promotion_id);
alter table public.pos_sale_promotions enable row level security;
revoke all on public.pos_sale_promotions from anon, authenticated;
grant select on public.pos_sale_promotions to authenticated;
drop policy if exists pos_sale_promotions_company_read on public.pos_sale_promotions;
create policy pos_sale_promotions_company_read on public.pos_sale_promotions for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.pos_sale_promotions;
create trigger zz_accountant_readonly before insert or update or delete on public.pos_sale_promotions for each statement execute function public.accountant_readonly_guard();

-- Después de cobrar: [{promotion_id, amount}]. Una vez por venta (un reintento no duplica ni pisa).
create or replace function public.record_sale_promotions(p_sale_id uuid, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_n integer;
begin
  select company_id into v_company from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if not exists (select 1 from public.pos_sales where id = p_sale_id and company_id = v_company) then raise exception 'Venta inválida'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 50 then raise exception 'Promociones inválidas'; end if;
  if exists (select 1 from public.pos_sale_promotions where sale_id = p_sale_id) then return 0; end if;
  insert into public.pos_sale_promotions (company_id, sale_id, promotion_id, amount)
  select v_company, p_sale_id, (r->>'promotion_id')::uuid, sum((r->>'amount')::numeric)
  from jsonb_array_elements(p_rows) r
  join public.promotions pr on pr.id = (r->>'promotion_id')::uuid and pr.company_id = v_company
  where (r->>'amount')::numeric > 0
  group by 3
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.record_sale_promotions(uuid, jsonb) from public, anon;
grant execute on function public.record_sale_promotions(uuid, jsonb) to authenticated;

-- Uso de cada promoción en el período (sin ventas anuladas).
create or replace function public.promotions_report(p_from date, p_to date)
returns table (promotion_id uuid, name text, kind text, sales integer, discount numeric, sales_total numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then raise exception 'Período inválido'; end if;
  return query
  select pr.id, pr.name, pr.kind, count(*)::integer, sum(sp.amount), sum(ps.total)
  from public.pos_sale_promotions sp
  join public.pos_sales ps on ps.id = sp.sale_id
  join public.promotions pr on pr.id = sp.promotion_id
  where sp.company_id = v_company and ps.voided_at is null
    and (ps.created_at at time zone 'America/Argentina/Buenos_Aires')::date between p_from and p_to
  group by pr.id, pr.name, pr.kind
  order by sum(sp.amount) desc;
end;
$$;
revoke all on function public.promotions_report(date, date) from public, anon;
grant execute on function public.promotions_report(date, date) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('260_super_cierre_piloto') on conflict do nothing;
