-- 243 (antes 241, renumerada por choque con 241_whatsapp_plan_full): con etiquetas de cajas, los envasados también restan unidad. Manda el producto, no el renglón.
--
-- Reclamo de Carplat (30/11/2026): "cuando vendo cajas y envasados no se descuentan las unidades, sí los kilos".
-- En 201, con la pantalla 'etiquetas_caja', solo restaba el renglón escaneado como caja (scale_ticket 'CAJA-...'):
-- se hizo así porque ROAST BEEF (KG) tenía el contador prendido y se vendía suelto. Desde entonces Carplat separó cada
-- corte en productos distintos (X (CAJA), X (ENVASADO), X (KG)), así que el producto ya dice si se cuenta: el que tiene
-- 'Contar unidades' prendido resta en cada venta, y el que se vende suelto lo tiene apagado.
--   caja escaneada ('CAJA-...')  → 1 (Mostrador pone una caja por renglón)
--   etiqueta(s) de balanza        → una por etiqueta (scale_tickets)
--   cargado a mano, por kilo      → 1
--   cargado a mano, por unidad    → la cantidad
-- Queda igual para todos (con o sin 'etiquetas_caja'). Anular sigue devolviendo lo que restó (pos_sales_void_packages).

create or replace function public.pos_sale_items_packages()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_unit text;
  v_tracks boolean;
  v_count integer;
begin
  if new.product_id is null then return null; end if;
  begin
    select unit, track_packages into v_unit, v_tracks from public.products where id = new.product_id;
    if not coalesce(v_tracks, false) then return null; end if;
    v_count := case
      when coalesce(new.scale_ticket, '') like 'CAJA-%' then 1
      when coalesce(new.scale_tickets, 0) > 0 then new.scale_tickets
      when v_unit = 'kg' then 1
      else greatest(round(new.quantity)::integer, 1)
    end;
    insert into public.product_package_moves (company_id, branch_id, product_id, delta, kind, reference_id, created_by)
    select s.company_id, s.branch_id, new.product_id, -v_count, 'venta', s.id, s.created_by
    from public.pos_sales s where s.id = new.sale_id;
  exception when others then
    null; -- un paquete sin contar es mejor que una venta frenada
  end;
  return null;
end;
$$;

revoke all on function public.pos_sale_items_packages() from public, anon, authenticated;

insert into public.schema_migrations (version) values ('243_envasados_restan_unidad') on conflict do nothing;
