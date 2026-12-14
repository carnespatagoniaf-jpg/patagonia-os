-- Presupuestos de balanzas (14/12/2026): vendemos balanzas Kretz y Laura (ventas de balanzas) arma y manda los
-- presupuestos desde el sistema. Tiene usuario propio, sin empresa ni perfil, y solo ve esto: la lista de precios
-- y los presupuestos con su seguimiento. El admin de plataforma ve lo mismo en el panel (pestaña Balanzas).

-- Quién vende balanzas (igual que platform_admins: sin políticas, solo la toca la service role).
create table public.scale_sellers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  phone text,
  email text,
  created_at timestamptz not null default now()
);
alter table public.scale_sellers enable row level security;
-- Cada vendedora ve solo su fila (nombre y teléfono para el PDF).
create policy scale_sellers_self on public.scale_sellers for select to authenticated using (user_id = (select auth.uid()));
-- El admin de plataforma ve la lista (pestaña Balanzas → Vendedoras). Altas y bajas: función scale-seller.
create policy scale_sellers_admin on public.scale_sellers for select to authenticated
  using (exists (select 1 from public.platform_admins where user_id = (select auth.uid())));
grant select on public.scale_sellers to authenticated;

create or replace function public.am_i_scale_seller()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.scale_sellers where user_id = auth.uid()) $$;

create or replace function public.can_manage_scale_quotes()
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.scale_sellers where user_id = auth.uid())
      or exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

revoke execute on function public.am_i_scale_seller() from public, anon;
revoke execute on function public.can_manage_scale_quotes() from public, anon;
grant execute on function public.am_i_scale_seller() to authenticated;
grant execute on function public.can_manage_scale_quotes() to authenticated;

-- Lista de precios: se carga una vez; en cada presupuesto se puede cambiar el precio.
create table public.scale_price_list (
  id uuid primary key default gen_random_uuid(),
  model text not null check (length(trim(model)) > 0),
  description text not null default '',
  price numeric(14,2) not null default 0 check (price >= 0),
  active boolean not null default true,
  sort_order int not null default 0,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null
);
alter table public.scale_price_list enable row level security;
create policy scale_price_list_all on public.scale_price_list for all to authenticated
  using (public.can_manage_scale_quotes()) with check (public.can_manage_scale_quotes());

-- Presupuestos. items: [{ "model": "...", "description": "...", "qty": 1, "unit_price": 0 }]
create table public.scale_quotes (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity (start with 1) unique,
  customer_name text not null check (length(trim(customer_name)) > 0),
  customer_business text not null default '',
  customer_phone text not null default '',
  customer_locality text not null default '',
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  discount numeric(14,2) not null default 0 check (discount >= 0),
  total numeric(14,2) not null default 0 check (total >= 0),
  notes text not null default '',
  valid_days int not null default 7 check (valid_days between 1 and 90),
  status text not null default 'enviado' check (status in ('borrador', 'enviado', 'aceptado', 'vendido', 'perdido')),
  status_note text not null default '',
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index scale_quotes_created_idx on public.scale_quotes (created_at desc);
alter table public.scale_quotes enable row level security;
create policy scale_quotes_all on public.scale_quotes for all to authenticated
  using (public.can_manage_scale_quotes()) with check (public.can_manage_scale_quotes());

create or replace function public.scale_touch_updated_at()
returns trigger language plpgsql set search_path = public
as $$ begin new.updated_at := now(); return new; end $$;
create trigger scale_quotes_touch before update on public.scale_quotes
  for each row execute function public.scale_touch_updated_at();
create trigger scale_price_list_touch before update on public.scale_price_list
  for each row execute function public.scale_touch_updated_at();

grant select, insert, update, delete on public.scale_price_list to authenticated;
grant select, insert, update, delete on public.scale_quotes to authenticated;

-- Los cuatro modelos de la página, sin precio: Laura los completa.
insert into public.scale_price_list (model, description, price, sort_order, updated_by) values
  ('Kretz Aura Eco 2', '30 kg · imprime ticket · batería de hasta 100 h', 0, 1, null),
  ('Kretz Report LT', '15/30 kg · imprime ticket y etiqueta · USB', 0, 2, null),
  ('Kretz Report NX', '15/30 kg · etiqueta con código de barras · red, WiFi y USB', 0, 3, null),
  ('Kretz Report PRO', '30 kg · etiqueta con código de barras y QR · visor color para el cliente', 0, 4, null);

-- Candado del Contador (155): no escribe en ninguna tabla, tampoco en estas.
drop trigger if exists zz_accountant_readonly on public.scale_sellers;
create trigger zz_accountant_readonly before insert or update or delete on public.scale_sellers
  for each statement execute function public.accountant_readonly_guard();
drop trigger if exists zz_accountant_readonly on public.scale_price_list;
create trigger zz_accountant_readonly before insert or update or delete on public.scale_price_list
  for each statement execute function public.accountant_readonly_guard();
drop trigger if exists zz_accountant_readonly on public.scale_quotes;
create trigger zz_accountant_readonly before insert or update or delete on public.scale_quotes
  for each statement execute function public.accountant_readonly_guard();
