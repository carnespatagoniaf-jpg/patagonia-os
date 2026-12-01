-- 251: Fiambrería, etapa 2 (pedido del dueño 30/11/2026): el rendimiento de cada pieza (horma de queso, bondiola,
-- jamón, salame). Solo para el Sistema Fiambrería ('sistema_fiambreria', migración 250).
--
-- Cómo se usa (Stock → Piezas):
--   * "Abrir pieza": se pesa la pieza entera al empezarla (ej. horma de pategrás 4,2 kg). NO mueve stock: los kilos
--     ya entraron con la compra.
--   * Se vende por peso como siempre, en Mostrador.
--   * "Terminar pieza": se pesa lo que se tira (cáscara, puntas, el último pedazo que no se fetea). Eso es la merma:
--     se carga como un decomiso (stock_wastes de la 151/152, motivo 'otro'), así el stock queda bien y aparece en
--     Reportes → Merma. La pieza queda con su rendimiento: (peso inicial − merma) / peso inicial.
--   * Con eso la web calcula, por producto, el rendimiento promedio y el costo real del kilo vendible (costo / rendimiento).
--   * Una pieza abierta por error se anula (no toca stock).
--
-- Lectura: RLS por empresa + restrictiva con el sistema prendido. Escritura: solo las funciones de abajo.

create table if not exists public.fiambre_pieces (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  product_id uuid not null references public.products(id),
  initial_kg numeric(10,3) not null check (initial_kg > 0),
  unit_cost numeric(14,2) not null default 0,
  opened_at timestamptz not null default now(),
  opened_by uuid references auth.users(id),
  status text not null default 'abierta' check (status in ('abierta', 'terminada', 'anulada')),
  waste_kg numeric(10,3) check (waste_kg is null or waste_kg >= 0),
  stock_waste_id uuid references public.stock_wastes(id),
  closed_at timestamptz,
  closed_by uuid references auth.users(id),
  notes text check (notes is null or length(notes) <= 200),
  check (waste_kg is null or waste_kg <= initial_kg)
);
create index if not exists fiambre_pieces_branch on public.fiambre_pieces (company_id, branch_id, status, opened_at desc);
create index if not exists fiambre_pieces_product on public.fiambre_pieces (company_id, product_id, closed_at desc);

create or replace function public.fiambreria_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select 'sistema_fiambreria' = any(c.features) from public.companies c where c.id = public.current_company_id()), false);
$$;
revoke all on function public.fiambreria_enabled() from public, anon;
grant execute on function public.fiambreria_enabled() to authenticated;

alter table public.fiambre_pieces enable row level security;
revoke all on public.fiambre_pieces from anon, authenticated;
grant select on public.fiambre_pieces to authenticated;
drop policy if exists fiambre_pieces_company_read on public.fiambre_pieces;
create policy fiambre_pieces_company_read on public.fiambre_pieces
  for select to authenticated using (company_id = public.current_company_id());
drop policy if exists fiambre_pieces_feature on public.fiambre_pieces;
create policy fiambre_pieces_feature on public.fiambre_pieces
  as restrictive for all to authenticated using (public.fiambreria_enabled()) with check (public.fiambreria_enabled());
drop trigger if exists zz_accountant_readonly on public.fiambre_pieces;
create trigger zz_accountant_readonly before insert or update or delete on public.fiambre_pieces
  for each statement execute function public.accountant_readonly_guard();

-- Quién: perfil activo de una empresa Fiambrería, un rol del local y (salvo dueño/administrador) su local.
create or replace function public.fiambre_piece_caller(p_branch_id uuid, out company_id uuid, out user_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  select * into v_profile from public.profiles where id = auth.uid() and active = true;
  if v_profile.id is null then raise exception 'Perfil inválido'; end if;
  if v_profile.role not in ('owner', 'admin', 'manager', 'cashier') then
    raise exception 'No tenés permiso para abrir o terminar piezas';
  end if;
  if not exists (select 1 from public.companies c where c.id = v_profile.company_id and 'sistema_fiambreria' = any(c.features)) then
    raise exception 'Las piezas son del sistema Fiambrería';
  end if;
  if not exists (select 1 from public.branches b where b.id = p_branch_id and b.company_id = v_profile.company_id and b.active) then
    raise exception 'Sucursal inválida';
  end if;
  if v_profile.role not in ('owner', 'admin') and not public.my_branch_allowed(p_branch_id) then
    raise exception 'Solo podés trabajar con las piezas de tu local';
  end if;
  company_id := v_profile.company_id;
  user_id := v_profile.id;
end;
$$;
revoke all on function public.fiambre_piece_caller(uuid) from public, anon, authenticated;

create or replace function public.fiambre_piece_open(p_branch_id uuid, p_product_id uuid, p_initial_kg numeric, p_notes text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_product public.products%rowtype;
  v_id uuid;
  v_kg numeric := round(p_initial_kg, 3);
begin
  select * into c from public.fiambre_piece_caller(p_branch_id);
  select * into v_product from public.products where id = p_product_id and company_id = c.company_id;
  if v_product.id is null then raise exception 'Producto inválido'; end if;
  if v_product.unit <> 'kg' then raise exception '% no se vende por kilo: no es una pieza', v_product.name; end if;
  if v_kg is null or v_kg <= 0 or v_kg > 200 then raise exception 'Poné lo que pesa la pieza entera (hasta 200 kg)'; end if;

  insert into public.fiambre_pieces (company_id, branch_id, product_id, initial_kg, unit_cost, opened_by, notes)
  values (c.company_id, p_branch_id, p_product_id, v_kg, coalesce(v_product.cost, 0), c.user_id, nullif(trim(coalesce(p_notes, '')), ''))
  returning id into v_id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, p_branch_id, c.user_id, 'fiambre.piece.open', 'fiambre_piece', v_id::text,
          jsonb_build_object('product_id', p_product_id, 'product', v_product.name, 'initial_kg', v_kg));
  return v_id;
end;
$$;

-- Terminar: la merma (lo que se tira) va como decomiso y deja el rendimiento.
create or replace function public.fiambre_piece_close(p_id uuid, p_waste_kg numeric, p_notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_p public.fiambre_pieces%rowtype;
  v_product_name text;
  v_waste numeric := round(coalesce(p_waste_kg, 0), 3);
  v_waste_id uuid;
begin
  select * into v_p from public.fiambre_pieces where id = p_id and company_id = public.current_company_id() for update;
  if v_p.id is null then raise exception 'Pieza inválida'; end if;
  select * into c from public.fiambre_piece_caller(v_p.branch_id);
  if v_p.status <> 'abierta' then raise exception 'La pieza ya está %', v_p.status; end if;
  if v_waste < 0 or v_waste > v_p.initial_kg then raise exception 'La merma va de 0 a % kg (lo que pesaba la pieza)', v_p.initial_kg; end if;

  if v_waste > 0 then
    select name into v_product_name from public.products where id = v_p.product_id;
    v_waste_id := public.register_stock_waste(v_p.branch_id, v_p.product_id, v_waste, 'otro',
      'Merma de pieza (cáscara, puntas)' || coalesce(' · ' || nullif(trim(coalesce(p_notes, '')), ''), ''), null, null);
  end if;

  update public.fiambre_pieces
  set status = 'terminada', waste_kg = v_waste, stock_waste_id = v_waste_id, closed_at = now(), closed_by = c.user_id,
      notes = coalesce(nullif(trim(coalesce(p_notes, '')), ''), notes)
  where id = v_p.id;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_p.branch_id, c.user_id, 'fiambre.piece.close', 'fiambre_piece', v_p.id::text,
          jsonb_build_object('initial_kg', v_p.initial_kg, 'waste_kg', v_waste, 'stock_waste_id', v_waste_id));
  return jsonb_build_object('initial_kg', v_p.initial_kg, 'waste_kg', v_waste,
                            'yield', round((v_p.initial_kg - v_waste) / v_p.initial_kg, 4));
end;
$$;

create or replace function public.fiambre_piece_void(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_p public.fiambre_pieces%rowtype;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  select * into v_p from public.fiambre_pieces where id = p_id and company_id = public.current_company_id() for update;
  if v_p.id is null then raise exception 'Pieza inválida'; end if;
  select * into c from public.fiambre_piece_caller(v_p.branch_id);
  if v_p.status <> 'abierta' then raise exception 'Solo se anula una pieza abierta'; end if;
  if v_reason is null then raise exception 'Escribí por qué se anula'; end if;
  update public.fiambre_pieces set status = 'anulada', closed_at = now(), closed_by = c.user_id, notes = left(v_reason, 200) where id = v_p.id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_p.branch_id, c.user_id, 'fiambre.piece.void', 'fiambre_piece', v_p.id::text, jsonb_build_object('reason', v_reason));
end;
$$;

revoke all on function public.fiambre_piece_open(uuid, uuid, numeric, text) from public, anon;
grant execute on function public.fiambre_piece_open(uuid, uuid, numeric, text) to authenticated;
revoke all on function public.fiambre_piece_close(uuid, numeric, text) from public, anon;
grant execute on function public.fiambre_piece_close(uuid, numeric, text) to authenticated;
revoke all on function public.fiambre_piece_void(uuid, text) from public, anon;
grant execute on function public.fiambre_piece_void(uuid, text) to authenticated;

insert into public.schema_migrations (version) values ('251_fiambreria_piezas') on conflict do nothing;
