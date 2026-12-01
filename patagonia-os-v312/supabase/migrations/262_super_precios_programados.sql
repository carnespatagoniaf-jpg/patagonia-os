-- 262: Precios programados (Supermercado, pedido del dueño 01/12/2026: competir con los sistemas de cadena).
--
-- La herramienta "Actualizar precios" puede dejar el cambio PROGRAMADO para un día: se guardan los precios nuevos ya
-- calculados (lo mismo que se vio en la vista previa) y la base los aplica sola ese día desde las 00:00 (hora
-- argentina). Lo aplica una tarea de pg_cron cada 15 minutos; además la pantalla de precios aplica los vencidos de su
-- empresa al abrirse (por si la tarea no corre, como en la base de pruebas del CI). Se puede cancelar o aplicar ya.
-- Cada aplicación queda en Auditoría y en el historial de precios (trigger de products, 179).

create table if not exists public.scheduled_price_batches (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (length(btrim(name)) between 1 and 120),
  apply_on date not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'aplicado', 'cancelado')),
  items_count integer not null default 0,
  applied_count integer,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  closed_by uuid references auth.users(id)
);
create index if not exists scheduled_price_batches_due on public.scheduled_price_batches (apply_on, created_at) where status = 'pendiente';
create index if not exists scheduled_price_batches_company on public.scheduled_price_batches (company_id, created_at desc);
alter table public.scheduled_price_batches enable row level security;
revoke all on public.scheduled_price_batches from anon, authenticated;
grant select on public.scheduled_price_batches to authenticated;
drop policy if exists scheduled_price_batches_company_read on public.scheduled_price_batches;
create policy scheduled_price_batches_company_read on public.scheduled_price_batches for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.scheduled_price_batches;
create trigger zz_accountant_readonly before insert or update or delete on public.scheduled_price_batches for each statement execute function public.accountant_readonly_guard();

create table if not exists public.scheduled_price_items (
  batch_id uuid not null references public.scheduled_price_batches(id) on delete cascade,
  company_id uuid not null references public.companies(id),
  product_id uuid not null references public.products(id),
  price_retail numeric(14,2) not null check (price_retail >= 0 and price_retail <= 1000000000),
  cost numeric(14,2) check (cost is null or (cost >= 0 and cost <= 1000000000)),
  primary key (batch_id, product_id)
);
alter table public.scheduled_price_items enable row level security;
revoke all on public.scheduled_price_items from anon, authenticated;
-- El costo no se muestra a la cajera (051): solo dueño, administrador y encargado leen el detalle.
grant select on public.scheduled_price_items to authenticated;
drop policy if exists scheduled_price_items_company_read on public.scheduled_price_items;
create policy scheduled_price_items_company_read on public.scheduled_price_items for select to authenticated
  using (company_id = public.current_company_id()
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role in ('owner', 'admin', 'manager')));

-- Programar: [{product_id, price_retail, cost?}] para el día p_apply_on (hoy o después, hasta un año).
create or replace function public.schedule_price_batch(p_name text, p_apply_on date, p_items jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_id uuid;
  v_n integer;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'No autorizado para programar precios'; end if;
  if p_apply_on is null or p_apply_on < public.today_ar() then raise exception 'La fecha tiene que ser hoy o más adelante'; end if;
  if p_apply_on > public.today_ar() + 365 then raise exception 'La fecha está a más de un año'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'No hay cambios para programar'; end if;
  if jsonb_array_length(p_items) > 5000 then raise exception 'Demasiados productos de una vez (máximo 5000)'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) r
    where not exists (select 1 from public.products p where p.id = (r->>'product_id')::uuid and p.company_id = v_company)
       or (r->>'price_retail') is null or (r->>'price_retail')::numeric < 0 or (r->>'price_retail')::numeric > 1000000000
       or ((r->>'cost') is not null and ((r->>'cost')::numeric < 0 or (r->>'cost')::numeric > 1000000000))
  ) then
    raise exception 'Hay un producto o un precio inválido';
  end if;
  if (select count(distinct r->>'product_id') from jsonb_array_elements(p_items) r) <> jsonb_array_length(p_items) then
    raise exception 'Hay un producto repetido';
  end if;

  insert into public.scheduled_price_batches (company_id, name, apply_on, created_by)
  values (v_company, coalesce(nullif(btrim(p_name), ''), 'Cambio de precios del ' || to_char(p_apply_on, 'DD/MM/YYYY')), p_apply_on, auth.uid())
  returning id into v_id;
  insert into public.scheduled_price_items (batch_id, company_id, product_id, price_retail, cost)
  select v_id, v_company, (r->>'product_id')::uuid, round((r->>'price_retail')::numeric, 2), round((r->>'cost')::numeric, 2)
  from jsonb_array_elements(p_items) r;
  get diagnostics v_n = row_count;
  update public.scheduled_price_batches set items_count = v_n where id = v_id;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_company, auth.uid(), 'product.price_batch_scheduled', 'scheduled_price_batch', v_id::text,
    jsonb_build_object('apply_on', p_apply_on, 'count', v_n));
  return v_id;
end;
$$;
revoke all on function public.schedule_price_batch(text, date, jsonb) from public, anon;
grant execute on function public.schedule_price_batch(text, date, jsonb) to authenticated;

-- Aplica un lote pendiente (interna). Los productos dados de baja o borrados se saltean. Devuelve cuántos cambiaron.
create or replace function public.apply_price_batch_internal(p_batch_id uuid, p_user uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch public.scheduled_price_batches%rowtype;
  v_changes jsonb;
  v_n integer;
begin
  select * into v_batch from public.scheduled_price_batches where id = p_batch_id for update;
  if v_batch.id is null or v_batch.status <> 'pendiente' then return 0; end if;

  with changed as (
    update public.products p
    set price_retail = i.price_retail, cost = coalesce(i.cost, p.cost)
    from public.scheduled_price_items i
    where i.batch_id = p_batch_id and p.id = i.product_id and p.company_id = v_batch.company_id
      and (p.price_retail is distinct from i.price_retail or (i.cost is not null and p.cost is distinct from i.cost))
    returning p.id, i.price_retail
  )
  select count(*), coalesce(jsonb_agg(jsonb_build_object('id', id, 'price_to', price_retail)), '[]'::jsonb)
  into v_n, v_changes from changed;

  update public.scheduled_price_batches
  set status = 'aplicado', applied_count = v_n, applied_at = now(), closed_by = p_user
  where id = p_batch_id;
  insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
  values (v_batch.company_id, coalesce(p_user, v_batch.created_by), 'product.bulk_price_update', 'scheduled_price_batch', p_batch_id::text,
    jsonb_build_object('count', v_n, 'scheduled', true, 'name', v_batch.name, 'apply_on', v_batch.apply_on, 'changes', v_changes));
  return v_n;
end;
$$;
revoke all on function public.apply_price_batch_internal(uuid, uuid) from public, anon, authenticated;

-- Los vencidos de todas las empresas (la llama pg_cron). Interna.
create or replace function public.apply_due_price_batches()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v record;
  v_total integer := 0;
begin
  for v in select id from public.scheduled_price_batches where status = 'pendiente' and apply_on <= public.today_ar() order by apply_on, created_at loop
    v_total := v_total + public.apply_price_batch_internal(v.id, null);
  end loop;
  return v_total;
end;
$$;
revoke all on function public.apply_due_price_batches() from public, anon, authenticated;

-- Los vencidos de MI empresa (la pantalla de precios al abrirse; cualquiera de la empresa: solo aplica lo que ya
-- programó un dueño, administrador o encargado y ya tocaba).
create or replace function public.apply_my_due_price_batches()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := public.current_company_id();
  v record;
  v_total integer := 0;
begin
  if v_company is null then return 0; end if;
  for v in select id from public.scheduled_price_batches
           where company_id = v_company and status = 'pendiente' and apply_on <= public.today_ar() order by apply_on, created_at loop
    v_total := v_total + public.apply_price_batch_internal(v.id, null);
  end loop;
  return v_total;
end;
$$;
revoke all on function public.apply_my_due_price_batches() from public, anon;
grant execute on function public.apply_my_due_price_batches() to authenticated;

-- "Aplicar ya" o "Cancelar" un lote pendiente (dueño, administrador o encargado).
create or replace function public.close_price_batch(p_batch_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_status text;
  v_n integer;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin', 'manager') then raise exception 'No autorizado'; end if;
  select status into v_status from public.scheduled_price_batches where id = p_batch_id and company_id = v_company for update;
  if v_status is null then raise exception 'Cambio de precios inválido'; end if;
  if v_status <> 'pendiente' then raise exception 'Ese cambio ya estaba %', v_status; end if;
  if p_action = 'aplicar' then
    v_n := public.apply_price_batch_internal(p_batch_id, auth.uid());
    return jsonb_build_object('ok', true, 'applied', v_n);
  elsif p_action = 'cancelar' then
    update public.scheduled_price_batches set status = 'cancelado', closed_by = auth.uid(), applied_at = now() where id = p_batch_id;
    insert into public.audit_log (company_id, user_id, action, entity_type, entity_id, new_data)
    values (v_company, auth.uid(), 'product.price_batch_canceled', 'scheduled_price_batch', p_batch_id::text, '{}'::jsonb);
    return jsonb_build_object('ok', true);
  end if;
  raise exception 'Acción inválida';
end;
$$;
revoke all on function public.close_price_batch(uuid, text) from public, anon;
grant execute on function public.close_price_batch(uuid, text) to authenticated;

-- Tarea cada 15 minutos (si pg_cron está; en la base de pruebas del CI no).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('precios-programados', '*/15 * * * *', 'select public.apply_due_price_batches()');
  end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('262_super_precios_programados') on conflict do nothing;
