-- Edición del precio general desde Stock, exclusiva de carnicerías.
create or replace function public.update_butcher_retail_price(p_branch_id uuid, p_product_id uuid, p_price numeric)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_features text[];
begin
  select * into v_profile from public.profiles where id = auth.uid() and active;
  if v_profile.id is null then raise exception 'Perfil inválido'; end if;
  select features into v_features from public.companies where id = v_profile.company_id and active;
  if not found or coalesce(v_features, '{}') && array['sin_carniceria', 'reparto', 'sistema_frigorifico',
      'sistema_envasado', 'sistema_fiambreria', 'sistema_supermercado'] then
    raise exception 'Esta operación requiere una carnicería activa';
  end if;
  if v_profile.role not in ('owner', 'admin', 'manager')
      or coalesce(v_profile.denied_permissions, '{}') @> array['inventory.adjust']
      or coalesce(v_features, '{}') @> array['no:inventory.adjust'] then
    raise exception 'No tenés permiso para cambiar el precio';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_profile.company_id and active)
      or not public.my_branch_allowed(p_branch_id) then raise exception 'Sucursal no autorizada'; end if;
  if p_price is null or p_price < 0 or p_price > 1000000000
      or p_price::text in ('NaN', 'Infinity', '-Infinity') then raise exception 'Precio inválido'; end if;
  if not exists (select 1 from public.products where id = p_product_id and company_id = v_profile.company_id
      and (branch_id is null or branch_id = p_branch_id) for update) then raise exception 'Producto inválido'; end if;
  perform public.bulk_update_product_prices(jsonb_build_array(jsonb_build_object(
    'product_id', p_product_id, 'price_retail', round(p_price, 2))));
end;
$$;
revoke all on function public.update_butcher_retail_price(uuid, uuid, numeric) from public, anon;
grant execute on function public.update_butcher_retail_price(uuid, uuid, numeric) to authenticated;
notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('303_editar_precio_stock') on conflict do nothing;
