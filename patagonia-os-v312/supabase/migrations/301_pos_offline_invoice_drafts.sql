-- Borrador fiscal de una venta cobrada offline. No es una factura ni programa su emisión.
-- No incluye la variante experimental 301_pos_fiscal_tasks: es una migración distinta.
create table public.pos_offline_invoice_drafts (
  sale_id uuid primary key references public.pos_sales(id) on delete cascade,
  customer_condition text not null check (customer_condition in ('consumidor_final','responsable_inscripto','monotributo','exento')),
  customer_doc text not null,
  customer_name text not null
);

alter table public.pos_offline_invoice_drafts enable row level security;
-- Sin lectura directa: la función de precarga verifica rol, empresa y sucursal.
revoke all on public.pos_offline_invoice_drafts from public, anon, authenticated;
create trigger zz_accountant_readonly before insert or update or delete on public.pos_offline_invoice_drafts
  for each statement execute function public.accountant_readonly_guard();

create function public.create_pos_sale_with_offline_invoice_draft(
  p_branch_id uuid, p_items jsonb, p_payments jsonb, p_pos_shift_id uuid,
  p_discount_amount numeric, p_surcharge_amount numeric, p_idempotency_key uuid,
  p_invoice_draft jsonb, p_scale_key text default null, p_papers jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_sale jsonb;
  v_id uuid;
  v_condition text := p_invoice_draft->>'customerCondition';
  v_doc text := coalesce(p_invoice_draft->>'doc','');
  v_name text := coalesce(p_invoice_draft->>'name','');
begin
  if v_company is null or not public.my_branch_allowed(p_branch_id) or not exists (
    select 1 from public.branches b join public.companies c on c.id=b.company_id
    where b.id=p_branch_id and c.id=v_company and b.active and c.active
      and not (coalesce(c.features,'{}') && array[
        'sistema_frigorifico','sistema_envasado','sistema_fiambreria','sistema_supermercado','reparto','sin_carniceria'
      ])
  ) then raise exception 'Borrador offline no disponible para esta sucursal'; end if;

  if p_idempotency_key is null or v_condition is null or
    v_condition not in ('consumidor_final','responsable_inscripto','monotributo','exento') then
    raise exception 'Borrador fiscal inválido';
  end if;
  -- Misma venta/pagos/stock que en main. El RPC solo se llama al subir una venta de la cola.
  if p_scale_key is null then
    v_sale := public.create_pos_sale(p_branch_id,p_items,p_payments,p_pos_shift_id,p_discount_amount,p_surcharge_amount,p_idempotency_key);
  else
    v_sale := public.create_pos_scale_sale(p_branch_id,p_items,p_payments,p_pos_shift_id,p_discount_amount,p_surcharge_amount,p_idempotency_key,p_scale_key,p_papers);
  end if;
  v_id := (v_sale->>'sale_id')::uuid;
  if not exists (select 1 from public.pos_sales where id=v_id and company_id=v_company and branch_id=p_branch_id) then
    raise exception 'La venta del borrador no pertenece a esta sucursal';
  end if;
  insert into public.pos_offline_invoice_drafts (sale_id,customer_condition,customer_doc,customer_name)
  values (v_id,v_condition,v_doc,v_name)
  on conflict (sale_id) do nothing;
  return v_sale;
end;
$$;
revoke all on function public.create_pos_sale_with_offline_invoice_draft(uuid,jsonb,jsonb,uuid,numeric,numeric,uuid,jsonb,text,jsonb) from public, anon;
grant execute on function public.create_pos_sale_with_offline_invoice_draft(uuid,jsonb,jsonb,uuid,numeric,numeric,uuid,jsonb,text,jsonb) to authenticated;

create function public.get_pos_offline_invoice_draft(p_sale_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_company uuid := public.current_company_id();
begin
  perform public.require_role(array['owner','admin']);
  return (
    select jsonb_build_object('customerCondition',d.customer_condition,'doc',d.customer_doc,'name',d.customer_name)
    from public.pos_offline_invoice_drafts d
    join public.pos_sales s on s.id=d.sale_id
    where s.id=p_sale_id and s.company_id=v_company and s.voided_at is null
      and public.my_branch_allowed(s.branch_id)
      and not exists (
        select 1 from public.invoices i where i.pos_sale_id=s.id and i.kind='factura' and i.status<>'rechazada'
      )
  );
end;
$$;
revoke all on function public.get_pos_offline_invoice_draft(uuid) from public, anon;
grant execute on function public.get_pos_offline_invoice_draft(uuid) to authenticated;

notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('301_pos_offline_invoice_drafts') on conflict do nothing;
