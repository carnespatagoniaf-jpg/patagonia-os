-- 261: Supermercado, fase 2 (pedido del dueño 01/12/2026: "arrancá con los 3").
--
-- 1) Controles de supervisor en la caja (pos_supervisor_rules): por empresa, qué pide la clave del supervisor
--    (la misma clave de autorización de anulaciones, 149): quitar un producto del ticket, cancelar el ticket entero,
--    un descuento a mano desde cierto %, y ver el resultado del cierre de caja (caja a ciegas estricta: la cajera no
--    ve si faltó o sobró aunque use el usuario del dueño). verify_supervisor_pin chequea la clave con el mismo bloqueo
--    de 149 (5 errores en 15 minutos) y deja cada autorización en la auditoría.
-- 2) Vencimientos en toda la tienda (product_lots): cada lote con su fecha y cantidad, cargado al recibir mercadería
--    o a mano. Al vencer: se marca vendido/retirado o se decomisa (register_stock_waste, motivo "vencido", descuenta
--    stock). waste_report: mermas por rubro (sector) y motivo, al costo.
-- 3) Posnet integrado (Mercado Pago Point, Orders API): payment_terminals asigna cada terminal a una caja de una
--    sucursal y a la cuenta de cobro; pos_terminal_orders guarda cada cobro mandado al posnet. La clave de acceso de
--    Mercado Pago del negocio la guarda la Edge Function mp-point CIFRADA (payment_terminal_credentials, sin políticas:
--    solo la función la lee), igual que los certificados de ARCA (137).

-- 1) Supervisor ---------------------------------------------------------------------------------------------------------
create table if not exists public.pos_supervisor_rules (
  company_id uuid primary key references public.companies(id),
  pin_remove_line boolean not null default false,
  pin_cancel_ticket boolean not null default false,
  pin_discount_pct numeric(5,2) check (pin_discount_pct is null or (pin_discount_pct >= 0 and pin_discount_pct <= 100)),
  strict_blind_close boolean not null default false,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);
alter table public.pos_supervisor_rules enable row level security;
revoke all on public.pos_supervisor_rules from anon, authenticated;
grant select on public.pos_supervisor_rules to authenticated;
drop policy if exists pos_supervisor_rules_company_read on public.pos_supervisor_rules;
create policy pos_supervisor_rules_company_read on public.pos_supervisor_rules for select to authenticated using (company_id = public.current_company_id());

-- Cambiar las reglas pide la clave (si ya hay una): las cajeras suelen usar el usuario del dueño y si no las apagarían.
drop function if exists public.save_pos_supervisor_rules(boolean, boolean, numeric, boolean);
create or replace function public.save_pos_supervisor_rules(p_pin text, p_remove_line boolean, p_cancel_ticket boolean, p_discount_pct numeric, p_strict_blind_close boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_matches boolean;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if (coalesce(p_remove_line, false) or coalesce(p_cancel_ticket, false) or p_discount_pct is not null or coalesce(p_strict_blind_close, false))
     and not exists (select 1 from public.company_void_pins where company_id = v_company) then
    raise exception 'Primero cargá la clave de autorización (Caja → Control de caja)';
  end if;
  if exists (select 1 from public.company_void_pins where company_id = v_company) then
    -- Con la clave mala se devuelve {ok:false} (no excepción): así el intento fallido queda contado para el bloqueo.
    if public.pos_void_pin_locked(v_company) then return jsonb_build_object('ok', false, 'error', 'Clave bloqueada por intentos fallidos: probá en 15 minutos'); end if;
    v_matches := public.pos_void_pin_matches(v_company, coalesce(p_pin, ''));
    if not coalesce(v_matches, false) then
      insert into public.pos_void_pin_failures (company_id, created_by) values (v_company, auth.uid());
      return jsonb_build_object('ok', false, 'error', 'Clave incorrecta');
    end if;
  end if;
  if p_discount_pct is not null and (p_discount_pct < 0 or p_discount_pct > 100) then raise exception 'El %% va de 0 a 100'; end if;
  insert into public.pos_supervisor_rules (company_id, pin_remove_line, pin_cancel_ticket, pin_discount_pct, strict_blind_close, updated_by)
  values (v_company, coalesce(p_remove_line, false), coalesce(p_cancel_ticket, false), p_discount_pct, coalesce(p_strict_blind_close, false), auth.uid())
  on conflict (company_id) do update set pin_remove_line = excluded.pin_remove_line, pin_cancel_ticket = excluded.pin_cancel_ticket,
    pin_discount_pct = excluded.pin_discount_pct, strict_blind_close = excluded.strict_blind_close, updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, auth.uid(), 'pos.supervisor_rules', 'company', v_company::text,
    jsonb_build_object('remove_line', p_remove_line, 'cancel_ticket', p_cancel_ticket, 'discount_pct', p_discount_pct, 'strict_blind_close', p_strict_blind_close));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.save_pos_supervisor_rules(text, boolean, boolean, numeric, boolean) from public, anon;
grant execute on function public.save_pos_supervisor_rules(text, boolean, boolean, numeric, boolean) to authenticated;

-- {ok} o {ok:false, locked} / {ok:false, reason:'sin_clave'}. Cada intento fallido suma al bloqueo de 149.
create or replace function public.verify_supervisor_pin(p_pin text, p_action text, p_detail jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid;
  v_branch uuid;
  v_matches boolean;
begin
  select company_id, branch_id into v_company, v_branch from public.profiles where id = v_user and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if p_action is null or p_action not in ('quitar_producto', 'cancelar_ticket', 'descuento', 'ver_cierre', 'control_caja') then
    raise exception 'Acción inválida';
  end if;
  if public.pos_void_pin_locked(v_company) then return jsonb_build_object('ok', false, 'locked', true); end if;
  v_matches := public.pos_void_pin_matches(v_company, p_pin);
  if v_matches is null then return jsonb_build_object('ok', false, 'reason', 'sin_clave'); end if;
  if not v_matches then
    insert into public.pos_void_pin_failures (company_id, created_by) values (v_company, v_user);
    return jsonb_build_object('ok', false, 'locked', public.pos_void_pin_locked(v_company));
  end if;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, v_branch, v_user, 'supervisor.' || p_action, 'pos', null, coalesce(p_detail, '{}'::jsonb));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.verify_supervisor_pin(text, text, jsonb) from public, anon;
grant execute on function public.verify_supervisor_pin(text, text, jsonb) to authenticated;

-- 2) Vencimientos y mermas ----------------------------------------------------------------------------------------------
create table if not exists public.product_lots (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  product_id uuid not null references public.products(id),
  lot text check (lot is null or length(lot) <= 40),
  expires_on date not null,
  quantity numeric(14,3) not null check (quantity > 0),
  status text not null default 'abierto' check (status in ('abierto', 'vendido', 'decomisado')),
  stock_waste_id uuid references public.stock_wastes(id),
  purchase_order_id uuid,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  closed_by uuid references auth.users(id),
  closed_at timestamptz
);
create index if not exists product_lots_open on public.product_lots (company_id, branch_id, expires_on) where status = 'abierto';
alter table public.product_lots enable row level security;
revoke all on public.product_lots from anon, authenticated;
grant select on public.product_lots to authenticated;
drop policy if exists product_lots_company_read on public.product_lots;
create policy product_lots_company_read on public.product_lots for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.product_lots;
create trigger zz_accountant_readonly before insert or update or delete on public.product_lots for each statement execute function public.accountant_readonly_guard();

-- Cargar lotes: [{product_id, expires_on, quantity, lot?}] de una sucursal. Dueño, administrador, encargado o producción.
create or replace function public.add_product_lots(p_branch_id uuid, p_rows jsonb, p_purchase_order_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_n integer;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager', 'production') then raise exception 'No tenés permiso para cargar vencimientos'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company) then raise exception 'Sucursal inválida'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 2000 then
    raise exception 'Lotes inválidos';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) r
    where not exists (select 1 from public.products p where p.id = (r->>'product_id')::uuid and p.company_id = v_company)
       or (r->>'expires_on') is null or coalesce((r->>'quantity')::numeric, 0) <= 0
       or (r->>'expires_on')::date < public.today_ar() - 30 or (r->>'expires_on')::date > public.today_ar() + 3650
  ) then
    raise exception 'Hay un renglón con producto, fecha o cantidad inválidos';
  end if;
  insert into public.product_lots (company_id, branch_id, product_id, lot, expires_on, quantity, purchase_order_id, created_by)
  select v_company, p_branch_id, (r->>'product_id')::uuid, nullif(btrim(coalesce(r->>'lot', '')), ''), (r->>'expires_on')::date,
    round((r->>'quantity')::numeric, 3), p_purchase_order_id, auth.uid()
  from jsonb_array_elements(p_rows) r;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.add_product_lots(uuid, jsonb, uuid) from public, anon;
grant execute on function public.add_product_lots(uuid, jsonb, uuid) to authenticated;

-- Cerrar un lote: 'vendido' (se vendió o se retiró) o 'decomisado' (se tira: decomiso por vencido, descuenta stock).
create or replace function public.close_product_lot(p_lot_id uuid, p_status text, p_quantity numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_lot public.product_lots%rowtype;
  v_waste uuid;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager', 'production') then raise exception 'No tenés permiso'; end if;
  select * into v_lot from public.product_lots where id = p_lot_id and company_id = v_company for update;
  if v_lot.id is null then raise exception 'Lote inválido'; end if;
  if v_lot.status <> 'abierto' then raise exception 'Ese lote ya estaba cerrado'; end if;
  if p_status not in ('vendido', 'decomisado') then raise exception 'Estado inválido'; end if;
  if p_status = 'decomisado' then
    v_waste := public.register_stock_waste(v_lot.branch_id, v_lot.product_id, coalesce(p_quantity, v_lot.quantity), 'vencido',
      'Lote' || coalesce(' ' || v_lot.lot, '') || ' vencido el ' || to_char(v_lot.expires_on, 'DD/MM/YYYY'), null, null);
  end if;
  update public.product_lots set status = p_status, stock_waste_id = v_waste, closed_by = auth.uid(), closed_at = now() where id = p_lot_id;
  return jsonb_build_object('ok', true, 'stock_waste_id', v_waste);
end;
$$;
revoke all on function public.close_product_lot(uuid, text, numeric) from public, anon;
grant execute on function public.close_product_lot(uuid, text, numeric) to authenticated;

-- Mermas por rubro (sector) y motivo, al costo de cada decomiso (sin anulados).
create or replace function public.waste_report(p_from date, p_to date, p_branch_id uuid default null)
returns table (category text, reason text, items integer, quantity numeric, cost numeric)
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
  select coalesce(pc.name, 'Sin rubro')::text, w.reason::text, count(*)::integer, sum(w.quantity), round(sum(w.quantity * w.unit_cost), 2)
  from public.stock_wastes w
  join public.products p on p.id = w.product_id
  left join public.product_categories pc on pc.id = p.category_id
  where w.company_id = v_company and w.voided_at is null
    and (p_branch_id is null or w.branch_id = p_branch_id)
    and (w.created_at at time zone 'America/Argentina/Buenos_Aires')::date between p_from and p_to
  group by 1, 2
  order by 5 desc;
end;
$$;
revoke all on function public.waste_report(date, date, uuid) from public, anon;
grant execute on function public.waste_report(date, date, uuid) to authenticated;

-- 3) Posnet integrado ---------------------------------------------------------------------------------------------------
create table if not exists public.payment_terminal_credentials (
  company_id uuid not null references public.companies(id) on delete cascade,
  provider text not null check (provider in ('mp_point')),
  token_cipher text not null,
  token_iv text not null,
  token_last4 text,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (company_id, provider)
);
alter table public.payment_terminal_credentials enable row level security;
revoke all on public.payment_terminal_credentials from anon, authenticated;

create table if not exists public.payment_terminals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  register_no integer not null default 1 check (register_no between 1 and 50),
  provider text not null default 'mp_point' check (provider in ('mp_point')),
  terminal_id text not null check (length(terminal_id) between 3 and 120),
  name text,
  account_id uuid not null references public.treasury_accounts(id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (company_id, terminal_id)
);
create unique index if not exists payment_terminals_one_per_register on public.payment_terminals (branch_id, register_no) where active;
alter table public.payment_terminals enable row level security;
revoke all on public.payment_terminals from anon, authenticated;
grant select on public.payment_terminals to authenticated;
drop policy if exists payment_terminals_company_read on public.payment_terminals;
create policy payment_terminals_company_read on public.payment_terminals for select to authenticated using (company_id = public.current_company_id());

create table if not exists public.pos_terminal_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  terminal_id uuid not null references public.payment_terminals(id),
  external_reference text not null unique,
  provider_order_id text,
  provider_payment_id text,
  amount numeric(14,2) not null check (amount > 0),
  status text not null default 'created',
  status_detail text,
  card_brand text,
  card_last4 text,
  authorization_code text,
  sale_id uuid references public.pos_sales(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pos_terminal_orders_company on public.pos_terminal_orders (company_id, created_at desc);
alter table public.pos_terminal_orders enable row level security;
revoke all on public.pos_terminal_orders from anon, authenticated;
grant select on public.pos_terminal_orders to authenticated;
drop policy if exists pos_terminal_orders_company_read on public.pos_terminal_orders;
create policy pos_terminal_orders_company_read on public.pos_terminal_orders for select to authenticated using (company_id = public.current_company_id());

-- Asignar una terminal a una caja (dueño o administrador). La terminal tiene que existir en su cuenta de Mercado Pago:
-- la pantalla la elige de la lista que trae la Edge Function.
create or replace function public.save_payment_terminal(p_branch_id uuid, p_register_no integer, p_terminal_id text, p_name text, p_account_id uuid, p_active boolean default true)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_id uuid;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company) then raise exception 'Sucursal inválida'; end if;
  if not exists (select 1 from public.treasury_accounts where id = p_account_id and company_id = v_company) then raise exception 'Cuenta inválida'; end if;
  if coalesce(p_active, true) then
    update public.payment_terminals set active = false
    where branch_id = p_branch_id and register_no = p_register_no and active and terminal_id <> btrim(p_terminal_id);
  end if;
  insert into public.payment_terminals (company_id, branch_id, register_no, terminal_id, name, account_id, active)
  values (v_company, p_branch_id, p_register_no, btrim(p_terminal_id), nullif(btrim(coalesce(p_name, '')), ''), p_account_id, coalesce(p_active, true))
  on conflict (company_id, terminal_id) do update set branch_id = excluded.branch_id, register_no = excluded.register_no, name = excluded.name,
    account_id = excluded.account_id, active = excluded.active
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.save_payment_terminal(uuid, integer, text, text, uuid, boolean) from public, anon;
grant execute on function public.save_payment_terminal(uuid, integer, text, text, uuid, boolean) to authenticated;

-- La venta cobrada con el posnet queda unida a su cobro (para controlar contra la liquidación de Mercado Pago).
create or replace function public.link_terminal_order_sale(p_external_reference text, p_sale_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := public.current_company_id();
begin
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if not exists (select 1 from public.pos_sales where id = p_sale_id and company_id = v_company) then raise exception 'Venta inválida'; end if;
  update public.pos_terminal_orders set sale_id = p_sale_id, updated_at = now()
  where external_reference = p_external_reference and company_id = v_company and sale_id is null;
end;
$$;
revoke all on function public.link_terminal_order_sale(text, uuid) from public, anon;
grant execute on function public.link_terminal_order_sale(text, uuid) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('261_super_fase2') on conflict do nothing;
