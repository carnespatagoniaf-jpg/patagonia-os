-- 303: Pantalla a pedido 'balanza_formato_unico' (companies.features): las balanzas Systel imprimen la etiqueta de
-- cada producto pesado con el formato único "25" + producto 5 + gramos 5 (Patagonia se lo manda al pasar los productos)
-- y Mostrador lo lee sin mirar el formato guardado de la sucursal. Se prende cliente por cliente desde el panel de
-- plataforma ("Pantallas a pedido"). Proyecto formato único, 18/12/2026.
--
-- Solo se suma la clave a la lista de set_company_feature (función entera, copiada de la 299, igual a producción el
-- 18/12/2026). La 302 está tomada por feature/balanza-factura (302_scale_ticket_pilot).

CREATE OR REPLACE FUNCTION public.set_company_feature(p_company_id uuid, p_feature text, p_enabled boolean)
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_features text[];
begin
  if not public.am_i_platform_admin() then
    raise exception 'No autorizado';
  end if;
  if p_feature is null or p_feature not in ('frigorifico', 'cuentas', 'gastos', 'reporte_ventas', 'ventas_detalle', 'paquetes',
                                             'venta_ruta', 'costo_parejo', 'traer_balanza', 'pedidos',
                                             'sin_carniceria', 'pedidos_tienda', 'productos_por_local', 'etiquetas_caja',
                                             'precios_excel', 'freezer', 'reparto', 'sistema_frigorifico', 'sistema_envasado',
                                             'sistema_fiambreria', 'sistema_supermercado', 'whatsapp', 'balanzas_v2',
                                             'delivery', 'caja_primer_conteo', 'qr_mercado_pago', 'clientes_cajero',
                                             'cierre_transferencia_sola', 'balanza_formato_unico') then
    raise exception 'Pantalla inválida';
  end if;
  update public.companies
  set features = case
    when coalesce(p_enabled, false) then (select array(select distinct unnest(features || array[p_feature])))
    else array_remove(features, p_feature)
  end
  where id = p_company_id
  returning features into v_features;
  if not found then
    raise exception 'Cliente inválido';
  end if;
  return v_features;
end;
$function$;

insert into public.schema_migrations (version) values ('303_feature_balanza_formato_unico') on conflict do nothing;
