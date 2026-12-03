-- 277: Delivery, etapa 1 (pedido del dueño 03/12/2026: "hoy se usa mucho el delivery, hasta en la carnicería").
--
-- Pantalla a pedido 'delivery' (companies.features, junto con 'pedidos'). Arma el camino de un pedido con envío, desde
-- que entra hasta que el cadete rinde la plata:
--
--   Para preparar (pendiente) → se pesa y se cobra en Mostrador → Listo para salir (listo) → sale con un cadete
--   (en_camino, dentro de un viaje) → Entregado / No estaba (vuelve a listo) → el cadete rinde el viaje.
--
-- La plata, sin inventar un camino nuevo:
--   * El pedido se cobra en Mostrador al prepararlo (como el "Cobrar en Mostrador" de 196): ahí se pesa y se cobra lo
--     que marca la balanza, nunca lo que pidió el cliente. La venta es una venta normal (create_pos_sale sin cambios):
--     baja stock y entra a Tesorería con el medio con el que va a pagar el cliente. delivery_order_charged lo deja
--     "listo" (no entregado) y guarda cuánto tiene que cobrar el cadete en la puerta: total de la venta − lo que ya pagó
--     (seña u online con Mercado Pago). Si al pesar dio de más, el cadete cobra la diferencia; si dio de menos, al
--     cliente le queda a favor (collect_amount 0, la web lo avisa).
--   * Hasta que el cadete vuelve, esa plata está "en la calle": la rendición del viaje compara el efectivo que dijo que
--     cobró con el que entrega (delivery_settle_trip). No mueve Tesorería: la venta ya entró al cobrarla.
--
-- El cadete no necesita usuario: cada viaje tiene un link secreto (delivery_trips.token, 256 bits al azar) que se le
-- manda por WhatsApp. Con ese link ve SOLO las entregas de ese viaje y las marca (delivery_courier_view / _mark, para
-- anon). El link deja de andar cuando el viaje se rinde o a las 18 horas.
--
-- Los pedidos sin 'delivery' siguen exactamente igual (el estado en_camino solo lo ponen estas funciones).

-- 1) La clave nueva en la lista de set_company_feature. Se redefine entera (regla de la auditoría 02/12: nada de
--    parchear la definición viva): es la unión de lo que tienen hoy producción y staging, más 'delivery'.
create or replace function public.set_company_feature(p_company_id uuid, p_feature text, p_enabled boolean)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_features text[];
begin
  if not public.am_i_platform_admin() then
    raise exception 'No autorizado';
  end if;
  if p_feature is null or p_feature not in ('frigorifico', 'cuentas', 'gastos', 'reporte_ventas', 'ventas_detalle', 'paquetes',
                                             'venta_ruta', 'costo_parejo', 'traer_balanza', 'pedidos',
                                             'sin_carniceria', 'pedidos_tienda', 'productos_por_local', 'etiquetas_caja',
                                             'precios_excel', 'freezer', 'reparto', 'sistema_frigorifico', 'sistema_envasado',
                                             'sistema_fiambreria', 'sistema_supermercado', 'whatsapp', 'balanzas_v2',
                                             'delivery') then
    raise exception 'Pantalla inválida';
  end if;
  update public.companies
  set features = case
    when coalesce(p_enabled, false) then (select array(select distinct unnest(features || array[p_feature])))
    else array_remove(features, p_feature)
  end
  where id = p_company_id
  returning features into v_features;
  if not found then
    raise exception 'Cliente inválido';
  end if;
  return v_features;
end;
$$;
revoke all on function public.set_company_feature(uuid, text, boolean) from public, anon;
grant execute on function public.set_company_feature(uuid, text, boolean) to authenticated;

-- 2) Estado nuevo "en camino" y datos de la entrega en el pedido.
do $mig$
declare r record;
begin
  for r in select conname from pg_constraint
           where conrelid = 'public.customer_orders'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) like '%status%' and pg_get_constraintdef(oid) like '%pendiente%'
  loop
    execute format('alter table public.customer_orders drop constraint %I', r.conname);
  end loop;
end
$mig$;
alter table public.customer_orders add constraint customer_orders_status_check
  check (status in ('pendiente', 'listo', 'en_camino', 'entregado', 'cancelado'));

create table if not exists public.delivery_trips (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  courier_name text not null check (length(btrim(courier_name)) between 1 and 60),
  token text not null unique check (length(token) >= 40),
  status text not null default 'en_camino' check (status in ('en_camino', 'rendido')),
  cash_expected numeric(14, 2),
  cash_received numeric(14, 2) check (cash_received is null or cash_received >= 0),
  settle_note text check (settle_note is null or length(settle_note) <= 200),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  settled_by uuid references auth.users(id),
  settled_at timestamptz
);
create index if not exists delivery_trips_branch_day on public.delivery_trips (company_id, branch_id, created_at desc);

alter table public.customer_orders add column if not exists delivery_trip_id uuid references public.delivery_trips(id) on delete set null;
-- Lo que se cobró en Mostrador (con el peso real) y lo que tiene que cobrar el cadete en la puerta.
alter table public.customer_orders add column if not exists charged_total numeric(14, 2) check (charged_total is null or charged_total >= 0);
alter table public.customer_orders add column if not exists collect_amount numeric(14, 2) check (collect_amount is null or collect_amount >= 0);
-- Lo que dijo el cadete al entregar.
alter table public.customer_orders add column if not exists delivery_result text check (delivery_result is null or delivery_result in ('entregado', 'no_estaba'));
alter table public.customer_orders add column if not exists collected_method text
  check (collected_method is null or collected_method in ('efectivo', 'qr', 'transferencia', 'ya_pago'));
alter table public.customer_orders add column if not exists collected_amount numeric(14, 2) check (collected_amount is null or collected_amount >= 0);
alter table public.customer_orders add column if not exists delivered_at timestamptz;
create index if not exists customer_orders_trip on public.customer_orders (delivery_trip_id) where delivery_trip_id is not null;

-- 3) Lectura de los viajes: los mismos que ven los pedidos de ese local.
create or replace function public.delivery_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.companies
    where id = (select public.current_company_id()) and 'delivery' = any(features) and 'pedidos' = any(features)
  );
$$;
revoke all on function public.delivery_enabled() from public, anon;
grant execute on function public.delivery_enabled() to authenticated;

alter table public.delivery_trips enable row level security;
revoke all on public.delivery_trips from anon, authenticated;
grant select on public.delivery_trips to authenticated;
drop policy if exists delivery_trips_read on public.delivery_trips;
create policy delivery_trips_read on public.delivery_trips for select to authenticated
  using (company_id = (select public.current_company_id()) and public.orders_branch_visible(branch_id));
drop policy if exists delivery_feature on public.delivery_trips;
create policy delivery_feature on public.delivery_trips as restrictive for select to authenticated
  using (public.delivery_enabled());
drop trigger if exists zz_accountant_readonly on public.delivery_trips;
create trigger zz_accountant_readonly before insert or update or delete on public.delivery_trips
  for each statement execute function public.accountant_readonly_guard();

-- 4) Helper interno: orders_caller + la pantalla 'delivery'.
create or replace function public.delivery_caller(p_branch_id uuid, out company_id uuid, out user_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare c record;
begin
  select * into c from public.orders_caller(p_branch_id);
  company_id := c.company_id;
  user_id := c.user_id;
  if not exists (select 1 from public.companies x where x.id = company_id and 'delivery' = any(x.features)) then
    raise exception 'Esta empresa no tiene Delivery';
  end if;
end;
$$;
revoke all on function public.delivery_caller(uuid) from public, anon, authenticated;

-- 5) Un pedido del local (cargado a mano, de WhatsApp o teléfono) pasa a ser con envío, o vuelve a retiro.
create or replace function public.set_order_delivery(p_id uuid, p_delivery text, p_address text, p_fee numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_order public.customer_orders%rowtype;
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
begin
  select * into v_order from public.customer_orders where id = p_id for update;
  if v_order.id is null then raise exception 'Pedido inválido'; end if;
  select * into c from public.delivery_caller(v_order.branch_id);
  if v_order.company_id <> c.company_id then raise exception 'Pedido inválido'; end if;
  if v_order.status not in ('pendiente', 'listo') then raise exception 'Ese pedido ya salió o está cerrado'; end if;
  if p_delivery is null or p_delivery not in ('retiro', 'envio') then raise exception 'Elegí retiro o envío'; end if;
  if p_delivery = 'envio' and (v_address is null or length(v_address) < 5 or length(v_address) > 200) then
    raise exception 'Poné la dirección de entrega';
  end if;
  if p_fee is not null and p_fee < 0 then raise exception 'El envío no puede ser negativo'; end if;

  update public.customer_orders
  set delivery = p_delivery,
      delivery_address = case when p_delivery = 'envio' then v_address end,
      delivery_fee = case when p_delivery = 'envio' then round(coalesce(p_fee, 0), 2) end,
      updated_at = now()
  where id = p_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, v_order.branch_id, c.user_id, 'customer_order.delivery', 'customer_order', p_id::text,
          jsonb_build_object('delivery', v_order.delivery, 'address', v_order.delivery_address, 'fee', v_order.delivery_fee),
          jsonb_build_object('delivery', p_delivery, 'address', v_address, 'fee', p_fee));
end;
$$;
revoke all on function public.set_order_delivery(uuid, text, text, numeric) from public, anon;
grant execute on function public.set_order_delivery(uuid, text, text, numeric) to authenticated;

-- 6) Cobrado en Mostrador (pesado): queda listo para salir y se sabe cuánto cobra el cadete.
--    Con la venta, el total sale de la venta (nunca del navegador). Sin la venta (quedó en la cola sin conexión), se usa
--    el total que manda la caja; la venta igual entra cuando vuelve internet.
create or replace function public.delivery_order_charged(p_id uuid, p_pos_sale_id uuid, p_total numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_order public.customer_orders%rowtype;
  v_total numeric(14, 2);
  v_collect numeric(14, 2);
begin
  select * into v_order from public.customer_orders where id = p_id for update;
  if v_order.id is null then raise exception 'Pedido inválido'; end if;
  select * into c from public.delivery_caller(v_order.branch_id);
  if v_order.company_id <> c.company_id then raise exception 'Pedido inválido'; end if;
  if v_order.status in ('entregado', 'cancelado') then raise exception 'Ese pedido ya está %', v_order.status; end if;
  if v_order.status = 'en_camino' then raise exception 'Ese pedido ya salió con el cadete'; end if;
  if v_order.delivery is distinct from 'envio' then raise exception 'Ese pedido no es con envío'; end if;

  if p_pos_sale_id is not null then
    select s.total into v_total from public.pos_sales s
    where s.id = p_pos_sale_id and s.company_id = c.company_id and s.branch_id = v_order.branch_id and s.voided_at is null;
    if v_total is null then raise exception 'Venta inválida'; end if;
  else
    if p_total is null or p_total < 0 then raise exception 'Falta el total cobrado'; end if;
    v_total := round(p_total, 2);
  end if;
  v_collect := greatest(0, v_total - coalesce(v_order.deposit, 0));

  update public.customer_orders
  set status = 'listo', pos_sale_id = coalesce(p_pos_sale_id, pos_sale_id), charged_total = v_total, collect_amount = v_collect,
      delivery_result = null, status_changed_at = now(), updated_at = now()
  where id = p_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, v_order.branch_id, c.user_id, 'customer_order.delivery_charged', 'customer_order', p_id::text,
          jsonb_build_object('status', v_order.status, 'total', v_order.total),
          jsonb_build_object('status', 'listo', 'pos_sale_id', p_pos_sale_id, 'charged_total', v_total, 'collect_amount', v_collect));
  return jsonb_build_object('charged_total', v_total, 'collect_amount', v_collect,
                            'in_favor', greatest(0, coalesce(v_order.deposit, 0) - v_total));
end;
$$;
revoke all on function public.delivery_order_charged(uuid, uuid, numeric) from public, anon;
grant execute on function public.delivery_order_charged(uuid, uuid, numeric) to authenticated;

-- 7) Sale el cadete: un viaje con los pedidos listos que lleva. Devuelve el link secreto.
create or replace function public.delivery_dispatch(p_order_ids uuid[], p_courier_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_branch uuid;
  v_trip uuid := gen_random_uuid();
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_name text := btrim(coalesce(p_courier_name, ''));
  v_count integer;
begin
  if p_order_ids is null or cardinality(p_order_ids) = 0 then raise exception 'Elegí al menos un pedido'; end if;
  if cardinality(p_order_ids) > 40 then raise exception 'Son muchos pedidos para un viaje (máximo 40)'; end if;
  if length(v_name) < 1 or length(v_name) > 60 then raise exception 'Poné el nombre del cadete'; end if;

  select min(o.branch_id::text)::uuid into v_branch from public.customer_orders o where o.id = any(p_order_ids);
  if v_branch is null then raise exception 'Pedido inválido'; end if;
  select * into c from public.delivery_caller(v_branch);

  -- Bloqueados, todos de esta empresa y local, con envío y listos.
  perform 1 from public.customer_orders o where o.id = any(p_order_ids) order by o.id for update;
  select count(*) into v_count from public.customer_orders o
  where o.id = any(p_order_ids) and o.company_id = c.company_id and o.branch_id = v_branch
    and o.delivery = 'envio' and o.status = 'listo';
  if v_count <> (select count(distinct x) from unnest(p_order_ids) x) then
    raise exception 'Solo salen pedidos con envío que estén listos, todos del mismo local';
  end if;

  insert into public.delivery_trips (id, company_id, branch_id, courier_name, token, created_by)
  values (v_trip, c.company_id, v_branch, v_name, v_token, c.user_id);

  update public.customer_orders
  set status = 'en_camino', delivery_trip_id = v_trip, delivery_result = null, collected_method = null,
      collected_amount = null, delivered_at = null, status_changed_at = now(), updated_at = now()
  where id = any(p_order_ids);

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, v_branch, c.user_id, 'delivery.dispatch', 'delivery_trip', v_trip::text, null,
          jsonb_build_object('courier', v_name, 'orders', to_jsonb(p_order_ids)));
  return jsonb_build_object('trip_id', v_trip, 'token', v_token);
end;
$$;
revoke all on function public.delivery_dispatch(uuid[], text) from public, anon;
grant execute on function public.delivery_dispatch(uuid[], text) to authenticated;

-- 8) Marcar una entrega (lo usan el link del cadete y el local). Interno.
create or replace function public.delivery_mark_core(p_order public.customer_orders, p_result text, p_method text, p_amount numeric, p_user uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amount numeric(14, 2);
begin
  if p_order.status <> 'en_camino' then raise exception 'Esa entrega ya está marcada'; end if;
  if p_result is null or p_result not in ('entregado', 'no_estaba') then raise exception 'Resultado inválido'; end if;

  if p_result = 'entregado' then
    if coalesce(p_order.collect_amount, 0) > 0 then
      if p_method is null or p_method not in ('efectivo', 'qr', 'transferencia') then raise exception 'Elegí cómo pagó'; end if;
    elsif p_method is null then
      p_method := 'ya_pago';
    elsif p_method not in ('efectivo', 'qr', 'transferencia', 'ya_pago') then
      raise exception 'Elegí cómo pagó';
    end if;
    v_amount := case when p_method = 'ya_pago' then 0 else round(coalesce(p_amount, p_order.collect_amount, 0), 2) end;
    if v_amount < 0 or v_amount > 100000000 then raise exception 'Monto inválido'; end if;
    update public.customer_orders
    set status = 'entregado', delivery_result = 'entregado', collected_method = p_method, collected_amount = v_amount,
        delivered_at = now(), status_changed_at = now(), updated_at = now()
    where id = p_order.id;
  else
    -- No estaba: vuelve al local listo para salir otra vez (queda en el viaje para la rendición).
    update public.customer_orders
    set status = 'listo', delivery_result = 'no_estaba', collected_method = null, collected_amount = null,
        delivered_at = null, status_changed_at = now(), updated_at = now()
    where id = p_order.id;
  end if;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (p_order.company_id, p_order.branch_id, p_user, 'delivery.mark', 'customer_order', p_order.id::text,
          jsonb_build_object('status', p_order.status),
          jsonb_build_object('result', p_result, 'method', p_method, 'amount', v_amount, 'trip', p_order.delivery_trip_id));
  return p_result;
end;
$$;
revoke all on function public.delivery_mark_core(public.customer_orders, text, text, numeric, uuid) from public, anon, authenticated;

-- Desde el local (el cadete no tiene celular, o avisó por teléfono).
create or replace function public.delivery_staff_mark(p_order_id uuid, p_result text, p_method text, p_amount numeric)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_order public.customer_orders%rowtype;
begin
  select * into v_order from public.customer_orders where id = p_order_id for update;
  if v_order.id is null then raise exception 'Pedido inválido'; end if;
  select * into c from public.delivery_caller(v_order.branch_id);
  if v_order.company_id <> c.company_id then raise exception 'Pedido inválido'; end if;
  return public.delivery_mark_core(v_order, p_result, p_method, p_amount, c.user_id);
end;
$$;
revoke all on function public.delivery_staff_mark(uuid, text, text, numeric) from public, anon;
grant execute on function public.delivery_staff_mark(uuid, text, text, numeric) to authenticated;

-- 9) El link del cadete (sin usuario). Un viaje vivo: sin rendir y de las últimas 18 horas.
create or replace function public.delivery_trip_by_token(p_token text)
returns public.delivery_trips
language sql
stable
security definer
set search_path = public
as $$
  select t.* from public.delivery_trips t
  join public.companies c on c.id = t.company_id and c.active and 'delivery' = any(c.features)
  where p_token is not null and length(p_token) >= 40 and t.token = p_token
    and t.status = 'en_camino' and t.created_at > now() - interval '18 hours';
$$;
revoke all on function public.delivery_trip_by_token(text) from public, anon, authenticated;

create or replace function public.delivery_courier_view(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_trip public.delivery_trips;
begin
  v_trip := public.delivery_trip_by_token(p_token);
  if v_trip.id is null then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object(
    'ok', true,
    'courier', v_trip.courier_name,
    'shop', (select b.name from public.branches b where b.id = v_trip.branch_id),
    'created_at', v_trip.created_at,
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'customer_name', o.customer_name, 'customer_phone', o.customer_phone,
        'address', o.delivery_address, 'notes', o.notes, 'status', o.status, 'result', o.delivery_result,
        'collect_amount', o.collect_amount, 'collected_method', o.collected_method, 'collected_amount', o.collected_amount,
        'payment_method', o.payment_method, 'cash_with', o.cash_with,
        'items', (select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'quantity', i.quantity, 'unit', i.unit) order by i.position), '[]'::jsonb)
                  from public.customer_order_items i join public.products p on p.id = i.product_id where i.order_id = o.id)
      ) order by o.created_at)
      from public.customer_orders o where o.delivery_trip_id = v_trip.id
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.delivery_courier_view(text) from public;
grant execute on function public.delivery_courier_view(text) to anon, authenticated;

create or replace function public.delivery_courier_mark(p_token text, p_order_id uuid, p_result text, p_method text, p_amount numeric)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trip public.delivery_trips;
  v_order public.customer_orders%rowtype;
begin
  v_trip := public.delivery_trip_by_token(p_token);
  if v_trip.id is null then raise exception 'Este viaje ya terminó. Pedile al local el link nuevo.'; end if;
  select * into v_order from public.customer_orders where id = p_order_id and delivery_trip_id = v_trip.id for update;
  if v_order.id is null then raise exception 'Esa entrega no es de este viaje'; end if;
  return public.delivery_mark_core(v_order, p_result, p_method, p_amount, null);
end;
$$;
revoke all on function public.delivery_courier_mark(text, uuid, text, text, numeric) from public;
grant execute on function public.delivery_courier_mark(text, uuid, text, text, numeric) to anon, authenticated;

-- 10) Rendición del viaje: el efectivo que dijo que cobró contra el que entrega. No mueve Tesorería.
create or replace function public.delivery_settle_trip(p_trip_id uuid, p_cash_received numeric, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_trip public.delivery_trips%rowtype;
  v_expected numeric(14, 2);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_trip from public.delivery_trips where id = p_trip_id for update;
  if v_trip.id is null then raise exception 'Viaje inválido'; end if;
  select * into c from public.delivery_caller(v_trip.branch_id);
  if v_trip.company_id <> c.company_id then raise exception 'Viaje inválido'; end if;
  if v_trip.status = 'rendido' then raise exception 'Ese viaje ya se rindió'; end if;
  if exists (select 1 from public.customer_orders o where o.delivery_trip_id = v_trip.id and o.status = 'en_camino') then
    raise exception 'Faltan marcar entregas de este viaje (entregado o no estaba)';
  end if;
  if p_cash_received is null or p_cash_received < 0 then raise exception 'Poné cuánta plata entregó'; end if;
  if v_note is not null and length(v_note) > 200 then raise exception 'La nota es muy larga'; end if;

  select coalesce(sum(o.collected_amount), 0) into v_expected from public.customer_orders o
  where o.delivery_trip_id = v_trip.id and o.delivery_result = 'entregado' and o.collected_method = 'efectivo';

  update public.delivery_trips
  set status = 'rendido', cash_expected = v_expected, cash_received = round(p_cash_received, 2), settle_note = v_note,
      settled_by = c.user_id, settled_at = now()
  where id = v_trip.id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (c.company_id, v_trip.branch_id, c.user_id, 'delivery.settle', 'delivery_trip', v_trip.id::text, null,
          jsonb_build_object('expected', v_expected, 'received', round(p_cash_received, 2), 'note', v_note));
  return jsonb_build_object('cash_expected', v_expected, 'cash_received', round(p_cash_received, 2),
                            'difference', round(p_cash_received, 2) - v_expected);
end;
$$;
revoke all on function public.delivery_settle_trip(uuid, numeric, text) from public, anon;
grant execute on function public.delivery_settle_trip(uuid, numeric, text) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('277_delivery') on conflict do nothing;
