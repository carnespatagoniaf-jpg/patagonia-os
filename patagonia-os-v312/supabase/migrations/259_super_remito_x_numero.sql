-- 259: Remito X con número propio (Supermercado, pedido del dueño 01/12/2026 para la prueba piloto).
--
-- La caja del súper puede imprimir una venta como "Remito X" (documento no válido como factura). Cada remito lleva un
-- número correlativo propio POR SUCURSAL (1, 2, 3…), que se pide al cobrar. Uno por venta: si la caja reintenta, vuelve
-- el mismo número. Se guarda el cliente que figura en el papel.

create table if not exists public.pos_remitos (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  branch_id uuid not null references public.branches(id),
  sale_id uuid not null references public.pos_sales(id),
  number integer not null check (number > 0),
  customer_name text check (customer_name is null or length(customer_name) <= 120),
  customer_doc text check (customer_doc is null or customer_doc ~ '^[0-9]{7,11}$'),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (branch_id, number),
  unique (sale_id)
);
create index if not exists pos_remitos_company on public.pos_remitos (company_id, created_at desc);

alter table public.pos_remitos enable row level security;
revoke all on public.pos_remitos from anon, authenticated;
grant select on public.pos_remitos to authenticated;
drop policy if exists pos_remitos_company_read on public.pos_remitos;
create policy pos_remitos_company_read on public.pos_remitos for select to authenticated using (company_id = public.current_company_id());
drop trigger if exists zz_accountant_readonly on public.pos_remitos;
create trigger zz_accountant_readonly before insert or update or delete on public.pos_remitos for each statement execute function public.accountant_readonly_guard();

create or replace function public.issue_remito_x(p_sale_id uuid, p_customer_name text default null, p_customer_doc text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_sale public.pos_sales%rowtype;
  v_existing public.pos_remitos%rowtype;
  v_number integer;
  v_doc text := nullif(regexp_replace(coalesce(p_customer_doc, ''), '\D', '', 'g'), '');
  v_name text := nullif(btrim(coalesce(p_customer_name, '')), '');
begin
  select company_id into v_company from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  select * into v_sale from public.pos_sales where id = p_sale_id and company_id = v_company;
  if v_sale.id is null then raise exception 'Venta inválida'; end if;
  if v_sale.voided_at is not null then raise exception 'La venta está anulada'; end if;
  if v_doc is not null and length(v_doc) not in (7, 8, 11) then raise exception 'El documento tiene que ser un DNI (7 u 8 números) o un CUIT (11)'; end if;
  if length(v_name) > 120 then raise exception 'El nombre del cliente es muy largo'; end if;

  -- Reintento: el mismo remito.
  select * into v_existing from public.pos_remitos where sale_id = p_sale_id;
  if v_existing.id is not null then
    return jsonb_build_object('id', v_existing.id, 'number', v_existing.number, 'repeated', true);
  end if;

  -- Número correlativo de la sucursal (de a uno por vez).
  perform pg_advisory_xact_lock(hashtext('remito_x:' || v_sale.branch_id::text));
  select * into v_existing from public.pos_remitos where sale_id = p_sale_id;
  if v_existing.id is not null then
    return jsonb_build_object('id', v_existing.id, 'number', v_existing.number, 'repeated', true);
  end if;
  select coalesce(max(number), 0) + 1 into v_number from public.pos_remitos where branch_id = v_sale.branch_id;

  insert into public.pos_remitos (company_id, branch_id, sale_id, number, customer_name, customer_doc, created_by)
  values (v_company, v_sale.branch_id, p_sale_id, v_number, v_name, v_doc, auth.uid())
  returning * into v_existing;
  return jsonb_build_object('id', v_existing.id, 'number', v_number, 'repeated', false);
end;
$$;
revoke all on function public.issue_remito_x(uuid, text, text) from public, anon;
grant execute on function public.issue_remito_x(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('259_super_remito_x_numero') on conflict do nothing;
