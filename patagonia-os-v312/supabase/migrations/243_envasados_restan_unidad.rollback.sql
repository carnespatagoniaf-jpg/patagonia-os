-- Vuelve atrás la 243: repone la regla de la 201 (con 'etiquetas_caja' solo restan las cajas escaneadas).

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
  v_boxes boolean;
begin
  if new.product_id is null then return null; end if;
  begin
    select unit, track_packages into v_unit, v_tracks from public.products where id = new.product_id;
    if not coalesce(v_tracks, false) then return null; end if;
    select 'etiquetas_caja' = any(c.features) into v_boxes
    from public.pos_sales s join public.companies c on c.id = s.company_id where s.id = new.sale_id;
    if coalesce(v_boxes, false) then
      -- Solo cajas: cada renglón de caja es una caja (Mostrador pone una por renglón).
      if coalesce(new.scale_ticket, '') not like 'CAJA-%' then return null; end if;
      v_count := 1;
    else
      v_count := case
        when coalesce(new.scale_tickets, 0) > 0 then new.scale_tickets
        when v_unit = 'kg' then 1
        else greatest(round(new.quantity)::integer, 1)
      end;
    end if;
    insert into public.product_package_moves (company_id, branch_id, product_id, delta, kind, reference_id, created_by)
    select s.company_id, s.branch_id, new.product_id, -v_count, 'venta', s.id, s.created_by
    from public.pos_sales s where s.id = new.sale_id;
  exception when others then
    null; -- un paquete sin contar es mejor que una venta frenada
  end;
  return null;
end;
$$;

delete from public.schema_migrations where version = '243_envasados_restan_unidad';
