-- Permite corregir el número correlativo de un cliente de carnicería desde su ficha.
-- El número continúa siendo único por empresa y los demás sistemas no lo pueden cambiar.
create or replace function public.customers_keep_number()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  f text[];
begin
  if new.number is not distinct from old.number then return new; end if;
  select * into p from public.profiles where id = auth.uid() and active;
  select features into f from public.companies where id = old.company_id and active;
  if p.id is null or p.company_id <> old.company_id or p.role not in ('owner', 'admin')
      or new.company_id <> old.company_id or not found
      or coalesce(f, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
          'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado']
      or coalesce(p.denied_permissions, '{}') @> array['customers.manage']
      or coalesce(f, '{}') @> array['no:customers.manage']
      or not public.my_branch_allowed(old.branch_id) then
    raise exception 'No tenés permiso para cambiar el número de cliente';
  end if;
  if new.number is null or new.number < 1 then raise exception 'El número de cliente debe ser positivo'; end if;
  perform pg_advisory_xact_lock(hashtext('customers_number:' || old.company_id::text));
  if exists (select 1 from public.customers where company_id = old.company_id
      and number = new.number and id <> old.id) then
    raise exception 'Ya existe un cliente con ese número';
  end if;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (old.company_id, old.branch_id, auth.uid(), 'customer.number_update', 'customer', old.id::text,
    jsonb_build_object('number_from', old.number, 'number_to', new.number));
  return new;
end;
$$;
revoke all on function public.customers_keep_number() from public, anon, authenticated;

-- Conserva la actualización de la ficha y cambia el número en la misma transacción.
-- Todos los argumentos son obligatorios para no hacer ambigua la firma anterior de nueve argumentos.
create or replace function public.update_butcher_customer(p_customer_id uuid, p_name text, p_phone text,
  p_notes text, p_payment_term_days int, p_active boolean, p_locality text, p_province text,
  p_address text, p_number int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  r := public.update_butcher_customer(p_customer_id, p_name, p_phone, p_notes,
    p_payment_term_days, p_active, p_locality, p_province, p_address);
  if p_number is not null then
    update public.customers set number = p_number where id = p_customer_id;
  end if;
  return r;
end;
$$;
revoke all on function public.update_butcher_customer(uuid,text,text,text,int,boolean,text,text,text,int) from public, anon;
grant execute on function public.update_butcher_customer(uuid,text,text,text,int,boolean,text,text,text,int) to authenticated;

notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('305_editar_numero_cliente') on conflict do nothing;
