-- 253: Supermercado, etapa 2 (pedido del dueño 30/11/2026): varias cajas por sucursal y devoluciones parciales.
--
-- 1) VARIAS CAJAS: hasta hoy una sucursal tenía un solo turno abierto (índice pos_shifts_one_open_per_branch, 041).
--    Ahora cada turno tiene su número de caja (register_no, 1 por defecto) y lo único es "un turno abierto por caja".
--    Todas las empresas siguen en la caja 1: para ellas no cambia nada. open_pos_shift recibe p_register_no (por
--    defecto 1). Las ventas, retiros y cierres ya iban por el id del turno, no por la sucursal.
--
-- 2) DEVOLUCIONES: devolver parte de una venta (o toda) sin anularla, también de otro día.
--    pos_sale_return(venta, renglones y cantidades, motivo, turno donde se devuelve la plata, cuenta, PIN):
--      * cada renglón no puede pasar lo vendido menos lo ya devuelto;
--      * el importe es la parte proporcional del renglón, con el descuento o recargo del ticket;
--      * el stock vuelve (movimiento 'sale_return');
--      * la plata sale del turno abierto (treasury_movements 'devolucion', por defecto el efectivo de esa caja): el
--        cierre de caja ya la cuenta, como cualquier movimiento del turno;
--      * si la venta tenía factura autorizada, se encola una NOTA DE CRÉDITO por el importe devuelto (la proporción del
--        neto y del IVA de la factura), que se autoriza con ARCA como las demás;
--      * pide el PIN de autorización de la empresa si tiene uno (como anular).
--    Una venta con devoluciones ya no se anula entera (la nota de crédito total se cruzaría con las parciales): se
--    devuelve lo que queda.

-- 1) Cajas --------------------------------------------------------------------------------------------------------

alter table public.pos_shifts add column if not exists register_no smallint not null default 1;
alter table public.pos_shifts drop constraint if exists pos_shifts_register_no_check;
alter table public.pos_shifts add constraint pos_shifts_register_no_check check (register_no between 1 and 99);
drop index if exists public.pos_shifts_one_open_per_branch;
create unique index if not exists pos_shifts_one_open_per_register on public.pos_shifts (branch_id, register_no) where status = 'open';

drop function if exists public.open_pos_shift(uuid, numeric, uuid, text, text);

-- La de la 172 con el número de caja.
create or replace function public.open_pos_shift(
  p_branch_id uuid,
  p_opening_cash numeric default 0,
  p_cashier_employee_id uuid default null,
  p_cashier_pin text default null,
  p_cashier_name text default null,
  p_register_no integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_existing_id uuid;
  v_shift_id uuid;
  v_cashier uuid;
  v_name text := nullif(left(btrim(regexp_replace(coalesce(p_cashier_name, ''), '\s+', ' ', 'g')), 60), '');
  v_register smallint := coalesce(p_register_no, 1);
begin
  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;

  select company_id into v_company_id
  from public.profiles
  where id = v_user_id and active = true;

  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  if not exists (
    select 1 from public.branches
    where id = p_branch_id and company_id = v_company_id and active = true
  ) then
    raise exception 'Sucursal inválida';
  end if;

  if v_register < 1 or v_register > 99 then
    raise exception 'El número de caja va de 1 a 99';
  end if;

  if p_opening_cash is not null and p_opening_cash < 0 then
    raise exception 'El fondo inicial no puede ser negativo';
  end if;

  select id into v_existing_id
  from public.pos_shifts
  where branch_id = p_branch_id and register_no = v_register and status = 'open';

  if v_existing_id is not null then
    return jsonb_build_object('id', v_existing_id, 'already_open', true);
  end if;

  if public.pos_cashier_required(v_company_id, p_branch_id) then
    v_cashier := public.pos_verify_cashier(v_company_id, p_branch_id, p_cashier_employee_id, p_cashier_pin);
  end if;
  if v_cashier is not null then v_name := null; end if;

  insert into public.pos_shifts (company_id, branch_id, opened_by, opening_cash, cashier_employee_id, cashier_name, register_no)
  values (v_company_id, p_branch_id, v_user_id, coalesce(p_opening_cash, 0), v_cashier, v_name, v_register)
  returning id into v_shift_id;

  insert into public.audit_log (
    company_id, branch_id, user_id, action, entity_type, entity_id, new_data
  ) values (
    v_company_id, p_branch_id, v_user_id, 'pos_shift.open', 'pos_shift', v_shift_id::text,
    jsonb_build_object('opening_cash', coalesce(p_opening_cash, 0), 'cashier_employee_id', v_cashier, 'cashier_name', v_name, 'register_no', v_register)
  );

  return jsonb_build_object('id', v_shift_id, 'already_open', false, 'cashier_employee_id', v_cashier, 'cashier_name', v_name, 'register_no', v_register);
end;
$$;
revoke all on function public.open_pos_shift(uuid, numeric, uuid, text, text, integer) from public, anon;
grant execute on function public.open_pos_shift(uuid, numeric, uuid, text, text, integer) to authenticated;

-- 2) Devoluciones -------------------------------------------------------------------------------------------------

create table if not exists public.pos_sale_returns (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  sale_id uuid not null references public.pos_sales(id),
  pos_shift_id uuid not null references public.pos_shifts(id),
  number integer not null,
  reason text not null check (length(reason) between 1 and 200),
  total numeric(14,2) not null check (total >= 0),
  refund_account_id uuid references public.treasury_accounts(id),
  refund_movement_id uuid references public.treasury_movements(id),
  credit_note_invoice_id uuid references public.invoices(id),
  authorized boolean not null default false,
  idempotency_key uuid,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (company_id, number),
  unique (company_id, idempotency_key)
);
create index if not exists pos_sale_returns_sale on public.pos_sale_returns (sale_id);
create index if not exists pos_sale_returns_shift on public.pos_sale_returns (pos_shift_id);

create table if not exists public.pos_sale_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.pos_sale_returns(id) on delete cascade,
  sale_item_id uuid not null references public.pos_sale_items(id),
  product_id uuid references public.products(id),
  quantity numeric(14,3) not null check (quantity > 0),
  amount numeric(14,2) not null check (amount >= 0)
);
create index if not exists pos_sale_return_items_item on public.pos_sale_return_items (sale_item_id);

alter table public.pos_sale_returns enable row level security;
alter table public.pos_sale_return_items enable row level security;
revoke all on public.pos_sale_returns, public.pos_sale_return_items from anon, authenticated;
grant select on public.pos_sale_returns, public.pos_sale_return_items to authenticated;
drop policy if exists pos_sale_returns_company_read on public.pos_sale_returns;
create policy pos_sale_returns_company_read on public.pos_sale_returns for select to authenticated using (company_id = public.current_company_id());
drop policy if exists pos_sale_return_items_company_read on public.pos_sale_return_items;
create policy pos_sale_return_items_company_read on public.pos_sale_return_items for select to authenticated
  using (exists (select 1 from public.pos_sale_returns r where r.id = return_id and r.company_id = public.current_company_id()));
drop trigger if exists zz_accountant_readonly on public.pos_sale_returns;
create trigger zz_accountant_readonly before insert or update or delete on public.pos_sale_returns
  for each statement execute function public.accountant_readonly_guard();
drop trigger if exists zz_accountant_readonly on public.pos_sale_return_items;
create trigger zz_accountant_readonly before insert or update or delete on public.pos_sale_return_items
  for each statement execute function public.accountant_readonly_guard();

-- Nota de crédito por una parte de la factura: el neto, el IVA y el desglose por alícuota en la misma proporción.
create or replace function public.arca_queue_partial_credit_note(p_invoice_id uuid, p_amount numeric, p_user_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.invoices%rowtype;
  v_credited numeric;
  v_amount numeric(14,2) := round(p_amount, 2);
  v_factor numeric;
  v_net numeric(14,2);
  v_breakdown jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_i integer := 0;
  v_count integer;
  v_lnet numeric(14,2);
  v_lvat numeric(14,2);
  v_net_left numeric(14,2);
  v_vat_left numeric(14,2);
  v_id uuid;
begin
  select * into v_inv from public.invoices where id = p_invoice_id for update;
  if v_inv.id is null or v_inv.kind <> 'factura' or v_inv.status <> 'autorizada' or v_amount <= 0 then
    return null;
  end if;
  select coalesce(sum(total), 0) into v_credited from public.invoices
  where related_invoice_id = v_inv.id and kind = 'nota_credito' and status <> 'rechazada';
  if v_credited + v_amount > v_inv.total + 0.01 then
    raise exception 'La nota de crédito pasaría el total de la factura';
  end if;

  v_factor := v_amount / nullif(v_inv.total, 0);
  v_net := round(coalesce(v_inv.net, 0) * v_factor, 2);
  -- Desglose por alícuota: cada línea en proporción; la última se lleva el redondeo para que sumen neto e IVA.
  v_breakdown := v_inv.vat_breakdown;
  if v_breakdown is not null and jsonb_typeof(v_breakdown) = 'array' and jsonb_array_length(v_breakdown) > 0 then
    v_count := jsonb_array_length(v_breakdown);
    v_net_left := v_net;
    v_vat_left := v_amount - v_net;
    for v_line in select * from jsonb_array_elements(v_breakdown) loop
      v_i := v_i + 1;
      if v_i = v_count then
        v_lnet := v_net_left;
        v_lvat := v_vat_left;
      else
        v_lnet := round((v_line->>'net')::numeric * v_factor, 2);
        v_lvat := round((v_line->>'vat')::numeric * v_factor, 2);
      end if;
      v_net_left := v_net_left - v_lnet;
      v_vat_left := v_vat_left - v_lvat;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('rate', (v_line->>'rate')::numeric, 'net', v_lnet, 'vat', v_lvat));
    end loop;
  else
    v_lines := v_breakdown;
  end if;

  insert into public.invoices (
    company_id, branch_id, pos_sale_id, customer_charge_id, kind, letter, voucher_type, point_of_sale, status,
    customer_doc_type, customer_doc_number, customer_name, customer_tax_condition,
    total, net, vat, vat_rate, vat_breakdown, related_invoice_id, created_by
  ) values (
    v_inv.company_id, v_inv.branch_id, v_inv.pos_sale_id, v_inv.customer_charge_id, 'nota_credito', v_inv.letter,
    case v_inv.voucher_type when 1 then 3 when 6 then 8 else 13 end, v_inv.point_of_sale, 'pendiente',
    v_inv.customer_doc_type, v_inv.customer_doc_number, v_inv.customer_name, v_inv.customer_tax_condition,
    v_amount, v_net, v_amount - v_net, v_inv.vat_rate, v_lines, v_inv.id, p_user_id
  )
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.arca_queue_partial_credit_note(uuid, numeric, uuid) from public, anon, authenticated;

-- p_items: [{item_id, quantity}]. p_refund_account_id null = el efectivo de esa caja.
create or replace function public.pos_sale_return(
  p_sale_id uuid,
  p_items jsonb,
  p_reason text,
  p_pos_shift_id uuid,
  p_refund_account_id uuid default null,
  p_auth_pin text default null,
  p_idempotency_key uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_sale public.pos_sales%rowtype;
  v_shift public.pos_shifts%rowtype;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_matches boolean;
  v_items_sum numeric;
  v_factor numeric;
  v_row jsonb;
  v_item public.pos_sale_items%rowtype;
  v_qty numeric;
  v_returned numeric;
  v_amount numeric(14,2);
  v_total numeric(14,2) := 0;
  v_return_id uuid := gen_random_uuid();
  v_number integer;
  v_account uuid;
  v_movement uuid;
  v_invoice uuid;
  v_nc uuid;
  v_existing public.pos_sale_returns%rowtype;
  v_lines jsonb := '[]'::jsonb;
begin
  if v_user_id is null then raise exception 'Usuario no autenticado'; end if;
  select company_id into v_company_id from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then raise exception 'Perfil inválido'; end if;

  -- Reintento (sin señal, doble clic): devuelve la misma devolución.
  if p_idempotency_key is not null then
    select * into v_existing from public.pos_sale_returns where company_id = v_company_id and idempotency_key = p_idempotency_key;
    if v_existing.id is not null then
      return jsonb_build_object('ok', true, 'id', v_existing.id, 'number', v_existing.number, 'total', v_existing.total, 'repeated', true);
    end if;
  end if;

  if v_reason is null then raise exception 'Escribí por qué se devuelve'; end if;

  select * into v_sale from public.pos_sales where id = p_sale_id and company_id = v_company_id for update;
  if v_sale.id is null then raise exception 'Venta inválida'; end if;
  if v_sale.voided_at is not null then raise exception 'Esa venta está anulada: no hay nada para devolver'; end if;

  select * into v_shift from public.pos_shifts where id = p_pos_shift_id and company_id = v_company_id for update;
  if v_shift.id is null or v_shift.status <> 'open' then raise exception 'Abrí la caja para devolver la plata'; end if;
  if v_shift.branch_id <> v_sale.branch_id then raise exception 'La venta es de otra sucursal: la devolución se hace en esa sucursal'; end if;

  v_matches := public.pos_void_pin_matches(v_company_id, p_auth_pin);
  if v_matches is not null then
    if public.pos_void_pin_locked(v_company_id) then
      return jsonb_build_object('ok', false, 'error', 'Demasiados intentos con el PIN equivocado. Esperá 15 minutos.');
    end if;
    if not v_matches then
      insert into public.pos_void_pin_failures (company_id, created_by) values (v_company_id, v_user_id);
      return jsonb_build_object('ok', false, 'error', 'PIN de autorización incorrecto.');
    end if;
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Elegí qué se devuelve';
  end if;

  -- Descuento o recargo del ticket: se reparte en proporción a cada renglón.
  select coalesce(sum(line_total), 0) into v_items_sum from public.pos_sale_items where sale_id = v_sale.id;
  v_factor := case when v_items_sum > 0 then v_sale.total / v_items_sum else 1 end;

  perform pg_advisory_xact_lock(hashtext('pos_sale_return:' || v_company_id::text));
  select coalesce(max(number), 0) + 1 into v_number from public.pos_sale_returns where company_id = v_company_id;

  insert into public.pos_sale_returns (id, company_id, branch_id, sale_id, pos_shift_id, number, reason, total, authorized, idempotency_key, created_by)
  values (v_return_id, v_company_id, v_sale.branch_id, v_sale.id, v_shift.id, v_number, left(v_reason, 200), 0, coalesce(v_matches, false), p_idempotency_key, v_user_id);

  for v_row in select * from jsonb_array_elements(p_items) loop
    select * into v_item from public.pos_sale_items where id = (v_row->>'item_id')::uuid and sale_id = v_sale.id for update;
    if v_item.id is null then raise exception 'Ese renglón no es de esta venta'; end if;
    v_qty := round((v_row->>'quantity')::numeric, 3);
    if v_qty is null or v_qty <= 0 then raise exception 'Cantidad inválida'; end if;
    select coalesce(sum(ri.quantity), 0) into v_returned from public.pos_sale_return_items ri where ri.sale_item_id = v_item.id;
    if v_returned + v_qty > v_item.quantity + 0.0005 then
      raise exception 'De "%" se vendieron % y ya se devolvieron %', coalesce(v_item.description, (select name from public.products where id = v_item.product_id)), v_item.quantity, v_returned;
    end if;
    v_amount := round(v_item.line_total * v_qty / v_item.quantity * v_factor, 2);
    insert into public.pos_sale_return_items (return_id, sale_item_id, product_id, quantity, amount)
    values (v_return_id, v_item.id, v_item.product_id, v_qty, v_amount);
    if v_item.product_id is not null then
      insert into public.inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reference_type, reference_id, reason, created_by)
      values (v_company_id, v_sale.branch_id, v_item.product_id, 'sale_return', v_qty, 'pos_sale_return', v_return_id,
              'Devolución ' || v_number || ': ' || left(v_reason, 100), v_user_id);
    end if;
    v_total := v_total + v_amount;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('item_id', v_item.id, 'quantity', v_qty, 'amount', v_amount));
  end loop;
  v_total := round(v_total);

  -- La plata sale de esta caja.
  if v_total > 0 then
    if p_refund_account_id is not null then
      if not exists (select 1 from public.treasury_accounts where id = p_refund_account_id and company_id = v_company_id and active) then
        raise exception 'Cuenta inválida para devolver la plata';
      end if;
      v_account := p_refund_account_id;
    else
      v_account := public.pos_shift_cash_account(v_shift.id);
      if v_account is null then raise exception 'No hay una cuenta de efectivo activa'; end if;
    end if;
    insert into public.treasury_movements (company_id, branch_id, account_id, direction, amount, movement_type, occurred_on, pos_shift_id, reference_type, reference_id, notes, created_by)
    values (v_company_id, v_sale.branch_id, v_account, 'out', v_total, 'devolucion', public.today_ar(), v_shift.id, 'pos_sale_return', v_return_id,
            'Devolución ' || v_number || ': ' || left(v_reason, 100), v_user_id)
    returning id into v_movement;
  end if;

  -- Factura autorizada de la venta: nota de crédito por lo devuelto.
  select id into v_invoice from public.invoices
  where pos_sale_id = v_sale.id and kind = 'factura' and status = 'autorizada'
  order by created_at desc limit 1;
  if v_invoice is not null and v_total > 0 then
    v_nc := public.arca_queue_partial_credit_note(v_invoice, v_total, v_user_id);
  end if;

  update public.pos_sale_returns
  set total = v_total, refund_account_id = v_account, refund_movement_id = v_movement, credit_note_invoice_id = v_nc
  where id = v_return_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company_id, v_sale.branch_id, v_user_id, 'pos_sale.return', 'pos_sale', v_sale.id::text,
          jsonb_build_object('return_id', v_return_id, 'number', v_number, 'total', v_total, 'reason', left(v_reason, 200),
                             'items', v_lines, 'credit_note', v_nc, 'authorized', coalesce(v_matches, false)));

  return jsonb_build_object('ok', true, 'id', v_return_id, 'number', v_number, 'total', v_total, 'credit_note_id', v_nc);
end;
$$;
revoke all on function public.pos_sale_return(uuid, jsonb, text, uuid, uuid, text, uuid) from public, anon;
grant execute on function public.pos_sale_return(uuid, jsonb, text, uuid, uuid, text, uuid) to authenticated;

-- Una venta con devoluciones no se anula entera (se devuelve lo que queda).
create or replace function public.pos_sales_block_void_with_returns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.voided_at is null and new.voided_at is not null
     and exists (select 1 from public.pos_sale_returns where sale_id = new.id) then
    raise exception 'Esta venta ya tiene devoluciones: devolvé lo que queda desde "Devolución" en vez de anularla';
  end if;
  return new;
end;
$$;
revoke all on function public.pos_sales_block_void_with_returns() from public, anon, authenticated;
drop trigger if exists pos_sales_block_void_with_returns on public.pos_sales;
create trigger pos_sales_block_void_with_returns before update of voided_at on public.pos_sales
  for each row execute function public.pos_sales_block_void_with_returns();

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('253_super_cajas_devoluciones') on conflict do nothing;
