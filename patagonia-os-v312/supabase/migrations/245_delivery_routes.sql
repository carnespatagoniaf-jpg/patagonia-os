-- 245: Recorridos y hoja de ruta (módulo Reparto, etapa 1). Pedido del dueño 29/11/2026: un sistema para repartos
-- de todo tipo (achureros, polleros, medias reses, cerdo). Se apoya en la venta en ruta (161): misma marca
-- companies.features 'venta_ruta', mismos camiones (branches.is_vehicle) y mismas ventas (route_sales).
--
--   * Un recorrido = nombre + camión (opcional) + días de la semana (1 = lunes … 7 = domingo, como isodow) + la lista
--     ordenada de clientes (paradas), cada uno con su dirección / referencia para el repartidor.
--   * Hoja de ruta = el recorrido en una fecha: cada parada con lo que debe el cliente, lo que se le vendió ese día
--     desde el camión (route_sales) y cómo terminó la visita (visitado / no estaba / no quiso).
--   * No mueve stock ni plata: vender sigue siendo route_sale. Esto solo ordena el día y deja registro de las visitas.
--
-- Armar recorridos: dueño o administrador. Ver la hoja y marcar visitas: además el vendedor del camión, solo en los
-- recorridos de SU camión o en los que no tienen camión.

create table if not exists public.delivery_routes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null,
  vehicle_branch_id uuid references public.branches(id),
  weekdays smallint[] not null default '{}',
  notes text,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  constraint delivery_routes_weekdays_ok check (weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[])
);
create index if not exists delivery_routes_company on public.delivery_routes (company_id, active);

create table if not exists public.delivery_route_stops (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  route_id uuid not null references public.delivery_routes(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  position integer not null,
  address text,
  notes text,
  unique (route_id, customer_id)
);
create index if not exists delivery_route_stops_route on public.delivery_route_stops (route_id, position);

create table if not exists public.delivery_visits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  route_id uuid not null references public.delivery_routes(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  visit_date date not null,
  status text not null check (status in ('visitado', 'no_estaba', 'no_quiso')),
  note text,
  marked_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  unique (route_id, customer_id, visit_date)
);
create index if not exists delivery_visits_route_date on public.delivery_visits (route_id, visit_date);

alter table public.delivery_routes enable row level security;
alter table public.delivery_route_stops enable row level security;
alter table public.delivery_visits enable row level security;

-- Solo lectura por empresa (las escrituras van por RPC, migración 175) y solo con la venta en ruta habilitada.
create or replace function public.delivery_routes_enabled()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.companies where id = public.current_company_id() and 'venta_ruta' = any(features));
$$;
revoke all on function public.delivery_routes_enabled() from public, anon;
grant execute on function public.delivery_routes_enabled() to authenticated;

do $$
declare t text;
begin
  foreach t in array array['delivery_routes', 'delivery_route_stops', 'delivery_visits'] loop
    execute format('drop policy if exists %I on public.%I', t || '_company_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (company_id = public.current_company_id())', t || '_company_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_feature', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (public.delivery_routes_enabled())', t || '_feature', t);
    execute format('drop trigger if exists zz_accountant_readonly on public.%I', t);
    execute format('create trigger zz_accountant_readonly before insert or update or delete on public.%I for each statement execute function public.accountant_readonly_guard()', t);
  end loop;
end $$;

-- El vendedor solo trabaja recorridos de su camión (o sin camión). Dueño/admin, todos. Interno: no se expone.
create or replace function public.delivery_route_for(p_caller public.profiles, p_route uuid)
returns public.delivery_routes
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  r public.delivery_routes%rowtype;
begin
  select * into r from public.delivery_routes where id = p_route and company_id = p_caller.company_id;
  if r.id is null then raise exception 'Recorrido inválido'; end if;
  if p_caller.role not in ('owner', 'admin') and r.vehicle_branch_id is not null and r.vehicle_branch_id is distinct from p_caller.branch_id then
    raise exception 'Ese recorrido es de otro camión';
  end if;
  return r;
end;
$$;
revoke all on function public.delivery_route_for(public.profiles, uuid) from public, anon, authenticated;

-- Crear (p_id null) o editar un recorrido.
create or replace function public.delivery_route_save(p_id uuid, p_name text, p_vehicle uuid, p_weekdays smallint[], p_notes text)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.profiles%rowtype := public.route_caller(true);
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_days smallint[];
  v_id uuid;
begin
  perform public.require_plan('estandar');
  if v_name is null then raise exception 'Poné un nombre al recorrido (ej. Martes: Quilmes)'; end if;
  if p_vehicle is not null and not public.route_vehicle_ok(v.company_id, p_vehicle) then raise exception 'Camión inválido'; end if;
  select coalesce(array_agg(distinct d order by d), '{}') into v_days from unnest(coalesce(p_weekdays, '{}')) d;
  if not (v_days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]) then raise exception 'Día inválido'; end if;

  if p_id is null then
    insert into public.delivery_routes (company_id, name, vehicle_branch_id, weekdays, notes, created_by)
    values (v.company_id, v_name, p_vehicle, v_days, nullif(trim(coalesce(p_notes, '')), ''), v.id)
    returning id into v_id;
  else
    update public.delivery_routes
       set name = v_name, vehicle_branch_id = p_vehicle, weekdays = v_days, notes = nullif(trim(coalesce(p_notes, '')), '')
     where id = p_id and company_id = v.company_id
    returning id into v_id;
    if v_id is null then raise exception 'Recorrido inválido'; end if;
  end if;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v.company_id, p_vehicle, v.id, case when p_id is null then 'delivery_route.create' else 'delivery_route.update' end, 'delivery_route', v_id::text,
          jsonb_build_object('name', v_name, 'vehicle', p_vehicle, 'weekdays', v_days));
  return v_id;
end;
$$;

-- Dar de baja / volver a activar. Las visitas viejas quedan.
create or replace function public.delivery_route_set_active(p_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.profiles%rowtype := public.route_caller(true);
begin
  perform public.require_plan('estandar');
  update public.delivery_routes set active = coalesce(p_active, false) where id = p_id and company_id = v.company_id;
  if not found then raise exception 'Recorrido inválido'; end if;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v.company_id, v.id, 'delivery_route.set_active', 'delivery_route', p_id::text, jsonb_build_object('active', p_active));
end;
$$;

-- Las paradas, en orden: [{customer_id, address, notes}]. Reemplaza la lista entera.
create or replace function public.delivery_route_set_stops(p_route uuid, p_stops jsonb)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.profiles%rowtype := public.route_caller(true);
  v_stop jsonb;
  v_customer uuid;
  v_pos integer := 0;
begin
  perform public.require_plan('estandar');
  if not exists (select 1 from public.delivery_routes where id = p_route and company_id = v.company_id) then
    raise exception 'Recorrido inválido';
  end if;
  if jsonb_typeof(coalesce(p_stops, '[]'::jsonb)) <> 'array' then raise exception 'Lista de paradas inválida'; end if;

  delete from public.delivery_route_stops where route_id = p_route;
  for v_stop in select * from jsonb_array_elements(coalesce(p_stops, '[]'::jsonb)) loop
    v_customer := (v_stop->>'customer_id')::uuid;
    if not exists (select 1 from public.customers where id = v_customer and company_id = v.company_id) then
      raise exception 'Cliente inválido';
    end if;
    if exists (select 1 from public.delivery_route_stops where route_id = p_route and customer_id = v_customer) then
      raise exception 'Hay un cliente repetido en el recorrido';
    end if;
    v_pos := v_pos + 1;
    insert into public.delivery_route_stops (company_id, route_id, customer_id, position, address, notes)
    values (v.company_id, p_route, v_customer, v_pos,
            nullif(trim(coalesce(v_stop->>'address', '')), ''), nullif(trim(coalesce(v_stop->>'notes', '')), ''));
  end loop;

  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v.company_id, v.id, 'delivery_route.stops', 'delivery_route', p_route::text, jsonb_build_object('count', v_pos));
  return v_pos;
end;
$$;

-- Hoja de ruta de un día: paradas en orden con saldo, lo vendido ese día desde el camión y la visita marcada.
create or replace function public.delivery_route_sheet(p_route uuid, p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v public.profiles%rowtype := public.route_caller(false);
  r public.delivery_routes%rowtype;
  v_stops jsonb;
begin
  perform public.require_plan('estandar');
  r := public.delivery_route_for(v, p_route);
  if p_date is null then raise exception 'Falta la fecha'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'customer_id', c.id,
           'name', c.name,
           'number', c.number,
           'phone', c.phone,
           'locality', c.locality,
           'position', s.position,
           'address', s.address,
           'notes', s.notes,
           'balance', coalesce(b.balance, 0),
           'sold', coalesce(sold.total, 0),
           'paid', coalesce(sold.paid, 0),
           'sales', coalesce(sold.n, 0),
           'status', dv.status,
           'visit_note', dv.note
         ) order by s.position), '[]'::jsonb)
    into v_stops
    from public.delivery_route_stops s
    join public.customers c on c.id = s.customer_id
    left join public.customer_balance b on b.customer_id = c.id
    left join public.delivery_visits dv on dv.route_id = s.route_id and dv.customer_id = s.customer_id and dv.visit_date = p_date
    left join lateral (
      select sum(rs.total) as total, sum(rs.paid) as paid, count(*) as n
        from public.route_sales rs
       where rs.company_id = v.company_id
         and rs.customer_id = c.id
         and (r.vehicle_branch_id is null or rs.vehicle_branch_id = r.vehicle_branch_id)
         and (rs.created_at at time zone 'America/Argentina/Buenos_Aires')::date = p_date
    ) sold on true
   where s.route_id = r.id;

  return jsonb_build_object('route_id', r.id, 'name', r.name, 'vehicle_id', r.vehicle_branch_id, 'weekdays', to_jsonb(r.weekdays),
                            'date', p_date, 'stops', v_stops);
end;
$$;

-- Marcar cómo terminó una visita. p_status null = desmarcar. Repetirla (cola sin señal) no duplica.
create or replace function public.delivery_visit_mark(p_route uuid, p_customer uuid, p_date date, p_status text, p_note text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.profiles%rowtype := public.route_caller(false);
  r public.delivery_routes%rowtype;
begin
  perform public.require_plan('estandar');
  r := public.delivery_route_for(v, p_route);
  if p_date is null then raise exception 'Falta la fecha'; end if;
  if not exists (select 1 from public.delivery_route_stops where route_id = r.id and customer_id = p_customer) then
    raise exception 'Ese cliente no está en el recorrido';
  end if;
  if p_status is null then
    delete from public.delivery_visits where route_id = r.id and customer_id = p_customer and visit_date = p_date;
    return;
  end if;
  if p_status not in ('visitado', 'no_estaba', 'no_quiso') then raise exception 'Estado de visita inválido'; end if;
  insert into public.delivery_visits (company_id, route_id, customer_id, visit_date, status, note, created_by)
  values (v.company_id, r.id, p_customer, p_date, p_status, nullif(trim(coalesce(p_note, '')), ''), v.id)
  on conflict (route_id, customer_id, visit_date)
  do update set status = excluded.status, note = excluded.note, marked_at = now(), created_by = excluded.created_by;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'delivery_route_save(uuid,text,uuid,smallint[],text)',
    'delivery_route_set_active(uuid,boolean)',
    'delivery_route_set_stops(uuid,jsonb)',
    'delivery_route_sheet(uuid,date)',
    'delivery_visit_mark(uuid,uuid,date,text,text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

insert into public.schema_migrations (version) values ('245_delivery_routes') on conflict do nothing;
