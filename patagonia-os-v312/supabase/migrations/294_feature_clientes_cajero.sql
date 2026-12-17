-- 294: Pantalla a pedido 'clientes_cajero' (companies.features): el cajero entra a Clientes para ver la cuenta
-- corriente de cada cliente y cargar ventas a cuenta. Pedido de Súper carnes luma (14/12/2026).
-- Se prende desde el panel de plataforma ("Pantallas a pedido").
--
-- Solo web (permissions.ts): la base ya lo permitía. Los clientes, ventas a cuenta y pagos se leen por empresa (RLS),
-- crear clientes y ventas a cuenta no pide rol, y editar o borrar ventas y pagos ya exige dueño/admin (178).
-- Acá solo se suma la clave a la lista de set_company_feature: la función entera (copiada de producción, igual en
-- staging el 14/12/2026, con la clave nueva al final de la lista).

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
                                             'delivery', 'caja_primer_conteo', 'qr_mercado_pago', 'clientes_cajero') then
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

insert into public.schema_migrations (version) values ('294_feature_clientes_cajero') on conflict do nothing;
