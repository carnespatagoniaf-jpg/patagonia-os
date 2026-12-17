-- 297: presupuestos de balanzas, parte 2.
-- * Costo de cada balanza y costo de cada venta, para saber cuánto se gana. Solo lo ve el admin de plataforma:
--   quien vende balanzas (Laura) no ve costos ni ganancias.
-- * Fecha de venta: al pasar un presupuesto a "vendido" se elige el día (por defecto, hoy). Ahí se guarda el
--   costo de esa venta con los costos de la lista de ese momento; después el admin lo puede corregir.
-- * El admin cambia el nombre y el celular de quien vende balanzas (sale en el PDF y en el mensaje).

alter table public.scale_quotes add column if not exists sold_at date;
update public.scale_quotes set sold_at = updated_at::date where status = 'vendido' and sold_at is null;

create table public.scale_item_costs (
  item_id uuid primary key references public.scale_price_list(id) on delete cascade,
  cost numeric(14,2) not null default 0 check (cost >= 0),
  updated_at timestamptz not null default now()
);
create table public.scale_quote_costs (
  quote_id uuid primary key references public.scale_quotes(id) on delete cascade,
  cost numeric(14,2) not null default 0 check (cost >= 0),
  updated_at timestamptz not null default now()
);
alter table public.scale_item_costs enable row level security;
alter table public.scale_quote_costs enable row level security;
create policy scale_item_costs_admin on public.scale_item_costs for select to authenticated
  using (exists (select 1 from public.platform_admins where user_id = (select auth.uid())));
create policy scale_quote_costs_admin on public.scale_quote_costs for select to authenticated
  using (exists (select 1 from public.platform_admins where user_id = (select auth.uid())));
-- Como todas las tablas (175): se lee directo, se escribe solo por funciones.
grant select on public.scale_item_costs to authenticated;
grant select on public.scale_quote_costs to authenticated;

create or replace function public.scale_require_platform_admin()
returns void language plpgsql stable security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.platform_admins where user_id = auth.uid()) then
    raise exception 'Solo el administrador puede hacer esto.' using errcode = '42501';
  end if;
end $$;

-- Costo de un presupuesto con los costos de la lista de hoy (se busca cada balanza por el nombre del modelo).
create or replace function public.scale_estimated_cost(p_quote_id uuid)
returns numeric language sql stable security definer set search_path = public
as $$
  select coalesce(sum(round(greatest(coalesce((it->>'qty')::numeric, 0), 0) * coalesce(c.cost, 0), 2)), 0)
  from public.scale_quotes q
  cross join lateral jsonb_array_elements(q.items) it
  left join lateral (
    select ic.cost from public.scale_price_list p join public.scale_item_costs ic on ic.item_id = p.id
    where lower(trim(p.model)) = lower(trim(it->>'model')) limit 1
  ) c on true
  where q.id = p_quote_id
$$;

create or replace function public.scale_set_item_cost(p_item_id uuid, p_cost numeric)
returns void language plpgsql security definer set search_path = public
as $$
begin
  perform public.scale_require_platform_admin();
  insert into public.scale_item_costs (item_id, cost) values (p_item_id, greatest(coalesce(p_cost, 0), 0))
  on conflict (item_id) do update set cost = excluded.cost, updated_at = now();
end $$;

create or replace function public.scale_set_quote_cost(p_quote_id uuid, p_cost numeric)
returns void language plpgsql security definer set search_path = public
as $$
begin
  perform public.scale_require_platform_admin();
  insert into public.scale_quote_costs (quote_id, cost) values (p_quote_id, greatest(coalesce(p_cost, 0), 0))
  on conflict (quote_id) do update set cost = excluded.cost, updated_at = now();
end $$;

-- Cambia el estado. Al quedar vendido: fecha de venta (la elegida, la que tenía o hoy) y, si no estaba, el costo.
drop function if exists public.scale_set_quote_status(uuid, text, text);
create or replace function public.scale_set_quote_status(p_id uuid, p_status text, p_note text, p_sold_at date default null)
returns void language plpgsql security definer set search_path = public
as $$
begin
  perform public.scale_require_manager();
  update public.scale_quotes
     set status = p_status,
         status_note = trim(coalesce(p_note, '')),
         sold_at = case when p_status = 'vendido' then coalesce(p_sold_at, sold_at, current_date) else null end
   where id = p_id;
  if not found then raise exception 'No se encontró ese presupuesto.'; end if;
  if p_status = 'vendido' then
    insert into public.scale_quote_costs (quote_id, cost) values (p_id, public.scale_estimated_cost(p_id))
    on conflict (quote_id) do nothing;
  end if;
end $$;

create or replace function public.scale_update_seller(p_user_id uuid, p_full_name text, p_phone text)
returns void language plpgsql security definer set search_path = public
as $$
begin
  perform public.scale_require_platform_admin();
  if length(trim(coalesce(p_full_name, ''))) = 0 then raise exception 'Falta el nombre.'; end if;
  update public.scale_sellers set full_name = trim(p_full_name), phone = nullif(trim(coalesce(p_phone, '')), '') where user_id = p_user_id;
  if not found then raise exception 'No se encontró esa vendedora.'; end if;
end $$;

-- Al guardar los costos de las ventas que ya estaban vendidas (antes de esta migración).
insert into public.scale_quote_costs (quote_id, cost)
select id, public.scale_estimated_cost(id) from public.scale_quotes where status = 'vendido'
on conflict (quote_id) do nothing;

revoke execute on function public.scale_require_platform_admin() from public, anon;
revoke execute on function public.scale_estimated_cost(uuid) from public, anon;
revoke execute on function public.scale_set_item_cost(uuid, numeric) from public, anon;
revoke execute on function public.scale_set_quote_cost(uuid, numeric) from public, anon;
revoke execute on function public.scale_set_quote_status(uuid, text, text, date) from public, anon;
revoke execute on function public.scale_update_seller(uuid, text, text) from public, anon;
grant execute on function public.scale_require_platform_admin() to authenticated;
grant execute on function public.scale_set_item_cost(uuid, numeric) to authenticated;
grant execute on function public.scale_set_quote_cost(uuid, numeric) to authenticated;
grant execute on function public.scale_set_quote_status(uuid, text, text, date) to authenticated;
grant execute on function public.scale_update_seller(uuid, text, text) to authenticated;

-- Candado del Contador (155).
create trigger zz_accountant_readonly before insert or update or delete on public.scale_item_costs
  for each statement execute function public.accountant_readonly_guard();
create trigger zz_accountant_readonly before insert or update or delete on public.scale_quote_costs
  for each statement execute function public.accountant_readonly_guard();
