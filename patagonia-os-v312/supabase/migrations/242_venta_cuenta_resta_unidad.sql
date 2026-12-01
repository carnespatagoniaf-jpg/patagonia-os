-- 242: la venta a cuenta (Clientes → "+ Venta a cuenta", y Venta en ruta) también resta unidades.
--
-- Reclamo de Carplat (30/11/2026): "en clientes no se baja". create_customer_charge_with_items descuenta los kilos
-- (inventory_movements 'venta_cuenta_corriente') pero nunca tocó product_package_moves: las unidades solo bajaban
-- desde Mostrador (157/201/243).
--
-- Misma regla que Mostrador desde la 243 (manda el producto): si el producto tiene "Contar unidades" prendido,
--   por kilo  → 1 por línea (en Clientes cada caja/etiqueta escaneada es una línea; las de kilo no se juntan)
--   por unidad → la cantidad
-- Se cuelga del movimiento de stock (ya trae local, producto y cantidad) en vez de tocar la función de la venta.
-- Si el producto usa el stock de otro (111), el movimiento llega con el de origen en product_id: la unidad se resta
-- del producto vendido (via_product_id).
-- Borrar la venta a cuenta (delete_customer_charge) devuelve lo que restó, como anular en Mostrador.

create or replace function public.customer_charge_packages()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_product uuid := coalesce(new.via_product_id, new.product_id);
  v_unit text;
  v_tracks boolean;
  v_factor numeric;
  v_count integer;
begin
  begin
    select unit, track_packages, coalesce(nullif(stock_factor, 0), 1) into v_unit, v_tracks, v_factor
    from public.products where id = v_product;
    if not coalesce(v_tracks, false) then return null; end if;
    if new.via_product_id is null then v_factor := 1; end if;
    v_count := case when v_unit = 'kg' then 1 else greatest(round(abs(new.quantity) / v_factor)::integer, 1) end;
    insert into public.product_package_moves (company_id, branch_id, product_id, delta, kind, reference_id, created_by)
    values (new.company_id, new.branch_id, v_product, -v_count, 'venta', new.reference_id, new.created_by);
  exception when others then
    null; -- una unidad sin contar es mejor que una venta frenada
  end;
  return null;
end;
$$;

drop trigger if exists customer_charge_packages on public.inventory_movements;
create trigger customer_charge_packages after insert on public.inventory_movements
  for each row
  when (new.reference_type = 'customer_charge' and new.movement_type = 'venta_cuenta_corriente' and new.quantity < 0
        and new.recipe_product_id is null)
  execute function public.customer_charge_packages();

create or replace function public.customer_charge_void_packages()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  begin
    insert into public.product_package_moves (company_id, branch_id, product_id, delta, kind, reference_id, created_by)
    select m.company_id, m.branch_id, m.product_id, -m.delta, 'anulacion', m.reference_id, auth.uid()
    from public.product_package_moves m
    where m.reference_id = old.id and m.kind = 'venta' and m.company_id = old.company_id;
  exception when others then
    null;
  end;
  return null;
end;
$$;

drop trigger if exists customer_charge_void_packages on public.customer_charges;
create trigger customer_charge_void_packages after delete on public.customer_charges
  for each row execute function public.customer_charge_void_packages();

revoke all on function public.customer_charge_packages() from public, anon, authenticated;
revoke all on function public.customer_charge_void_packages() from public, anon, authenticated;

insert into public.schema_migrations (version) values ('242_venta_cuenta_resta_unidad') on conflict do nothing;
