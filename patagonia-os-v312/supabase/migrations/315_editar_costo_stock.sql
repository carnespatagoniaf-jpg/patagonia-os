-- Edición rápida del costo desde Stock sin enviar ni sobrescribir otros campos.
create or replace function public.update_product_cost(p_branch_id uuid, p_product_id uuid, p_cost numeric)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_old_cost numeric;
  v_cost numeric;
begin
  select * into v_profile from public.profiles where id = auth.uid() and active;
  if v_profile.id is null or v_profile.role not in ('owner', 'admin', 'manager', 'production') then
    raise exception 'No tenés permiso para cambiar el costo';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_profile.company_id and active)
      or not public.my_branch_allowed(p_branch_id) then
    raise exception 'Sucursal no autorizada';
  end if;
  if p_cost is null or p_cost::text in ('NaN', 'Infinity', '-Infinity')
      or p_cost < 0 or p_cost > 1000000000 then
    raise exception 'Costo inválido';
  end if;
  v_cost := round(p_cost, 2);
  select cost into v_old_cost from public.products
  where id = p_product_id and company_id = v_profile.company_id
    and (branch_id is null or branch_id = p_branch_id)
  for update;
  if not found then raise exception 'Producto inválido'; end if;
  if v_old_cost is not distinct from v_cost then return; end if;

  update public.products set cost = v_cost where id = p_product_id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (v_profile.company_id, p_branch_id, v_profile.id, 'product.cost_update', 'product', p_product_id::text,
    jsonb_build_object('old_cost', v_old_cost, 'cost', v_cost));
end;
$$;
revoke all on function public.update_product_cost(uuid, uuid, numeric) from public, anon;
grant execute on function public.update_product_cost(uuid, uuid, numeric) to authenticated;
notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('315_editar_costo_stock') on conflict do nothing;
