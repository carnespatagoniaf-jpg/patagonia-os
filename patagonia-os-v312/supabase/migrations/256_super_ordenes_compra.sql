-- 256: Supermercado, etapa 4 (pedido del dueño 01/12/2026): órdenes de compra, recepción contra la orden e inventario
-- con lector.
--
-- 1) ÓRDENES DE COMPRA (purchase_orders + purchase_order_items): número correlativo por empresa, proveedor, sucursal,
--    fecha esperada, renglones con cantidad y precio pactado. Se arman a mano o desde el "pedido sugerido" (la web lo
--    calcula: features/purchases/suggested-order.ts). Estados: abierta → parcial → recibida, o anulada.
-- 2) RECEPCIÓN (receive_purchase_order): lo que llegó, escaneado en la web. Se carga como una COMPRA de siempre
--    (create_purchase_transaction: suma stock y deuda con el proveedor) al precio pactado; lo que llegó y no estaba en la
--    orden, al costo del producto. Suma lo recibido a cada renglón y la orden queda parcial o recibida ("cerrar" la da
--    por recibida aunque falte algo). Cada recepción queda unida a su compra (purchase_order_receipts).
-- 3) INVENTARIO CON LECTOR (adjust_stock_counts): el conteo de varios productos de una vez; cada uno queda con lo
--    contado (movimiento 'adjustment', como adjust_product_stock de la 023) y un solo motivo.

create table if not exists public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  supplier_id uuid not null references public.suppliers(id),
  number integer not null,
  status text not null default 'abierta' check (status in ('abierta', 'parcial', 'recibida', 'anulada')),
  expected_on date,
  notes text check (notes is null or length(notes) <= 300),
  void_reason text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, number)
);
create index if not exists purchase_orders_company on public.purchase_orders (company_id, status, created_at desc);

create table if not exists public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.purchase_orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null default 0 check (unit_price >= 0),
  received_qty numeric(14,3) not null default 0 check (received_qty >= 0),
  unique (order_id, product_id)
);

create table if not exists public.purchase_order_receipts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.purchase_orders(id),
  purchase_id uuid not null references public.purchases(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists purchase_order_receipts_order on public.purchase_order_receipts (order_id);

alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
alter table public.purchase_order_receipts enable row level security;
revoke all on public.purchase_orders, public.purchase_order_items, public.purchase_order_receipts from anon, authenticated;
grant select on public.purchase_orders, public.purchase_order_items, public.purchase_order_receipts to authenticated;
drop policy if exists purchase_orders_company_read on public.purchase_orders;
create policy purchase_orders_company_read on public.purchase_orders for select to authenticated using (company_id = public.current_company_id());
drop policy if exists purchase_order_items_company_read on public.purchase_order_items;
create policy purchase_order_items_company_read on public.purchase_order_items for select to authenticated
  using (exists (select 1 from public.purchase_orders o where o.id = order_id and o.company_id = public.current_company_id()));
drop policy if exists purchase_order_receipts_company_read on public.purchase_order_receipts;
create policy purchase_order_receipts_company_read on public.purchase_order_receipts for select to authenticated
  using (exists (select 1 from public.purchase_orders o where o.id = order_id and o.company_id = public.current_company_id()));
do $$
declare t text;
begin
  foreach t in array array['purchase_orders', 'purchase_order_items', 'purchase_order_receipts'] loop
    execute format('drop trigger if exists zz_accountant_readonly on public.%I', t);
    execute format('create trigger zz_accountant_readonly before insert or update or delete on public.%I for each statement execute function public.accountant_readonly_guard()', t);
  end loop;
end $$;

-- Quién: dueño, administrador o encargado de una sucursal que le toca.
create or replace function public.purchase_order_caller(p_branch_id uuid, out company_id uuid, out user_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  user_id := auth.uid();
  if user_id is null then raise exception 'Usuario no autenticado'; end if;
  select p.company_id, p.role into company_id, v_role from public.profiles p where p.id = user_id and p.active = true;
  if company_id is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'Solo el dueño, un administrador o el encargado'; end if;
  if not exists (select 1 from public.branches b where b.id = p_branch_id and b.company_id = purchase_order_caller.company_id and b.active) then
    raise exception 'Sucursal inválida';
  end if;
  if v_role = 'manager' and not public.my_branch_allowed(p_branch_id) then raise exception 'Solo las órdenes de tu sucursal'; end if;
end;
$$;
revoke all on function public.purchase_order_caller(uuid) from public, anon, authenticated;

-- Crear o cambiar una orden abierta sin recepciones. p_items: [{product_id, quantity, unit_price}].
create or replace function public.save_purchase_order(
  p_id uuid, p_branch_id uuid, p_supplier_id uuid, p_expected_on date, p_notes text, p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_id uuid := p_id;
  v_order public.purchase_orders%rowtype;
  v_number integer;
  v_item jsonb;
  v_product uuid;
  v_qty numeric;
  v_price numeric;
begin
  select * into c from public.purchase_order_caller(p_branch_id);
  if not exists (select 1 from public.suppliers where id = p_supplier_id and company_id = c.company_id and active) then
    raise exception 'Proveedor inválido';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'La orden no tiene productos'; end if;
  if jsonb_array_length(p_items) > 2000 then raise exception 'Hasta 2.000 productos por orden'; end if;

  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('purchase_order:' || c.company_id::text));
    select coalesce(max(number), 0) + 1 into v_number from public.purchase_orders where company_id = c.company_id;
    insert into public.purchase_orders (company_id, branch_id, supplier_id, number, expected_on, notes, created_by)
    values (c.company_id, p_branch_id, p_supplier_id, v_number, p_expected_on, nullif(trim(coalesce(p_notes, '')), ''), c.user_id)
    returning id into v_id;
  else
    select * into v_order from public.purchase_orders where id = v_id and company_id = c.company_id for update;
    if v_order.id is null then raise exception 'Orden inválida'; end if;
    if v_order.status <> 'abierta' or exists (select 1 from public.purchase_order_receipts where order_id = v_id) then
      raise exception 'La orden ya tiene mercadería recibida: no se cambia';
    end if;
    update public.purchase_orders
    set branch_id = p_branch_id, supplier_id = p_supplier_id, expected_on = p_expected_on, notes = nullif(trim(coalesce(p_notes, '')), ''), updated_at = now()
    where id = v_id;
    delete from public.purchase_order_items where order_id = v_id;
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_product := (v_item->>'product_id')::uuid;
    v_qty := round((v_item->>'quantity')::numeric, 3);
    v_price := round(coalesce((v_item->>'unit_price')::numeric, 0), 2);
    if not exists (select 1 from public.products where id = v_product and company_id = c.company_id) then raise exception 'Producto inválido'; end if;
    if v_qty is null or v_qty <= 0 then raise exception 'Cantidad inválida'; end if;
    if v_price < 0 then raise exception 'Precio inválido'; end if;
    insert into public.purchase_order_items (order_id, product_id, quantity, unit_price)
    values (v_id, v_product, v_qty, v_price)
    on conflict (order_id, product_id) do update set quantity = public.purchase_order_items.quantity + excluded.quantity;
  end loop;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, p_branch_id, c.user_id, case when p_id is null then 'purchase_order.create' else 'purchase_order.update' end,
          'purchase_order', v_id::text, jsonb_build_object('supplier_id', p_supplier_id, 'items', jsonb_array_length(p_items)));
  return jsonb_build_object('id', v_id, 'number', (select number from public.purchase_orders where id = v_id));
end;
$$;
revoke all on function public.save_purchase_order(uuid, uuid, uuid, date, text, jsonb) from public, anon;
grant execute on function public.save_purchase_order(uuid, uuid, uuid, date, text, jsonb) to authenticated;

create or replace function public.void_purchase_order(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_order public.purchase_orders%rowtype;
begin
  select * into v_order from public.purchase_orders where id = p_id and company_id = public.current_company_id() for update;
  if v_order.id is null then raise exception 'Orden inválida'; end if;
  select * into c from public.purchase_order_caller(v_order.branch_id);
  if v_order.status not in ('abierta', 'parcial') then raise exception 'La orden ya está %', v_order.status; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Escribí por qué se anula'; end if;
  update public.purchase_orders set status = 'anulada', void_reason = left(trim(p_reason), 200), updated_at = now() where id = p_id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_order.branch_id, c.user_id, 'purchase_order.void', 'purchase_order', p_id::text, jsonb_build_object('reason', p_reason));
end;
$$;
revoke all on function public.void_purchase_order(uuid, text) from public, anon;
grant execute on function public.void_purchase_order(uuid, text) to authenticated;

-- Recibir. p_items: [{product_id, quantity}] (lo que llegó). p_close: la orden queda recibida aunque falte algo.
create or replace function public.receive_purchase_order(
  p_id uuid, p_items jsonb, p_purchase_date date, p_invoice_number text, p_close boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_order public.purchase_orders%rowtype;
  v_row jsonb;
  v_product uuid;
  v_qty numeric;
  v_price numeric;
  v_purchase_items jsonb := '[]'::jsonb;
  v_result jsonb;
  v_purchase_id uuid;
  v_pending boolean;
  v_unit text;
begin
  select * into v_order from public.purchase_orders where id = p_id and company_id = public.current_company_id() for update;
  if v_order.id is null then raise exception 'Orden inválida'; end if;
  select * into c from public.purchase_order_caller(v_order.branch_id);
  if v_order.status not in ('abierta', 'parcial') then raise exception 'La orden ya está %', v_order.status; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'No llegó nada para recibir'; end if;

  for v_row in select * from jsonb_array_elements(p_items) loop
    v_product := (v_row->>'product_id')::uuid;
    v_qty := round((v_row->>'quantity')::numeric, 3);
    if v_qty is null or v_qty <= 0 then continue; end if;
    select p.unit into v_unit from public.products p where p.id = v_product and p.company_id = c.company_id;
    if v_unit is null then raise exception 'Producto inválido'; end if;
    -- Precio pactado en la orden; si no estaba en la orden, el costo del producto.
    select unit_price into v_price from public.purchase_order_items where order_id = p_id and product_id = v_product;
    if v_price is null then select coalesce(cost, 0) into v_price from public.products where id = v_product; end if;
    v_purchase_items := v_purchase_items || jsonb_build_array(jsonb_build_object(
      'product_id', v_product, 'quantity', v_qty, 'unit', case when v_unit = 'kg' then 'kg' else 'unit' end, 'unit_price', v_price));
    update public.purchase_order_items set received_qty = received_qty + v_qty where order_id = p_id and product_id = v_product;
    if not found then
      insert into public.purchase_order_items (order_id, product_id, quantity, unit_price, received_qty) values (p_id, v_product, v_qty, v_price, v_qty);
    end if;
  end loop;
  if jsonb_array_length(v_purchase_items) = 0 then raise exception 'No llegó nada para recibir'; end if;

  -- La compra de siempre: suma stock y deuda con el proveedor.
  v_result := public.create_purchase_transaction(v_order.branch_id, v_order.supplier_id, coalesce(p_purchase_date, public.today_ar()),
                                                 nullif(trim(coalesce(p_invoice_number, '')), ''), v_purchase_items);
  v_purchase_id := coalesce((v_result->>'id')::uuid, (v_result->>'purchase_id')::uuid);
  insert into public.purchase_order_receipts (order_id, purchase_id, created_by) values (p_id, v_purchase_id, c.user_id);

  select exists (select 1 from public.purchase_order_items where order_id = p_id and received_qty + 0.0005 < quantity) into v_pending;
  update public.purchase_orders
  set status = case when coalesce(p_close, false) or not v_pending then 'recibida' else 'parcial' end, updated_at = now()
  where id = p_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_order.branch_id, c.user_id, 'purchase_order.receive', 'purchase_order', p_id::text,
          jsonb_build_object('purchase_id', v_purchase_id, 'items', v_purchase_items, 'closed', coalesce(p_close, false)));
  return jsonb_build_object('purchase_id', v_purchase_id, 'total', v_result->'total',
                            'status', (select status from public.purchase_orders where id = p_id));
end;
$$;
revoke all on function public.receive_purchase_order(uuid, jsonb, date, text, boolean) from public, anon;
grant execute on function public.receive_purchase_order(uuid, jsonb, date, text, boolean) to authenticated;

-- 3) Inventario con lector: varios productos contados de una vez. p_items: [{product_id, counted}].
create or replace function public.adjust_stock_counts(p_branch_id uuid, p_items jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid;
  v_role text;
  v_row jsonb;
  v_product uuid;
  v_counted numeric;
  v_current numeric;
  v_delta numeric;
  v_changed integer := 0;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_out jsonb := '[]'::jsonb;
begin
  select company_id, role into v_company, v_role from public.profiles where id = v_user and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager', 'production') then raise exception 'No tenés permiso para ajustar el stock'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company and active) then raise exception 'Sucursal inválida'; end if;
  if v_role in ('manager', 'production') and not public.my_branch_allowed(p_branch_id) then raise exception 'Solo el stock de tu sucursal'; end if;
  if v_reason is null then raise exception 'El motivo es obligatorio'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'No hay nada contado'; end if;
  if jsonb_array_length(p_items) > 5000 then raise exception 'Hasta 5.000 productos por vez'; end if;

  for v_row in select * from jsonb_array_elements(p_items) loop
    v_product := (v_row->>'product_id')::uuid;
    v_counted := round((v_row->>'counted')::numeric, 3);
    if v_counted is null or v_counted < 0 then raise exception 'Cantidad contada inválida'; end if;
    if not exists (select 1 from public.products where id = v_product and company_id = v_company) then raise exception 'Producto inválido'; end if;
    select coalesce(sum(quantity), 0) into v_current from public.inventory_movements
    where company_id = v_company and branch_id = p_branch_id and product_id = v_product;
    v_delta := v_counted - v_current;
    if v_delta <> 0 then
      insert into public.inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reference_type, reason, created_by)
      values (v_company, p_branch_id, v_product, 'adjustment', v_delta, 'stock_count', 'Inventario: ' || left(v_reason, 150), v_user);
      v_changed := v_changed + 1;
      v_out := v_out || jsonb_build_array(jsonb_build_object('product_id', v_product, 'previous', v_current, 'counted', v_counted, 'delta', v_delta));
    end if;
  end loop;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, p_branch_id, v_user, 'stock.count', 'branch', p_branch_id::text,
          jsonb_build_object('reason', v_reason, 'counted', jsonb_array_length(p_items), 'changed', v_changed, 'changes', v_out));
  return jsonb_build_object('counted', jsonb_array_length(p_items), 'changed', v_changed);
end;
$$;
revoke all on function public.adjust_stock_counts(uuid, jsonb, text) from public, anon;
grant execute on function public.adjust_stock_counts(uuid, jsonb, text) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('256_super_ordenes_compra') on conflict do nothing;
