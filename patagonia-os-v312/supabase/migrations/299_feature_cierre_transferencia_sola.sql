-- 299: Pantalla a pedido 'cierre_transferencia_sola' (companies.features): al cerrar la caja, la transferencia viene
-- llena con lo vendido por transferencia en el turno y la cajera cuenta el efectivo y llena lo demás.
-- Pedido de Súper carnes luma (14/12/2026). Se prende desde el panel de plataforma ("Pantallas a pedido").
--
-- Solo web (BlindCloseForm): el cierre manda el monto como si la cajera lo hubiera escrito; check_pos_shift_count y
-- close_pos_shift no cambian. Acá solo se suma la clave a la lista de set_company_feature (función entera, copiada
-- de producción el 14/12/2026 con 'clientes_cajero' de la 294).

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
                                             'cierre_transferencia_sola') then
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

insert into public.schema_migrations (version) values ('299_feature_cierre_transferencia_sola') on conflict do nothing;
