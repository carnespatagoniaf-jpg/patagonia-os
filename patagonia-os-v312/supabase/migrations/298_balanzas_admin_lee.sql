-- 298: el admin de plataforma no veía la lista de vendedoras ni los costos de balanzas (296/297).
-- Las reglas miraban platform_admins directo, y esa tabla no se ve desde la sesión del usuario: daba siempre falso.
-- Ahora usan am_i_platform_admin() (security definer, 025), como el resto del panel.
alter policy scale_sellers_admin on public.scale_sellers using ((select public.am_i_platform_admin()));
alter policy scale_item_costs_admin on public.scale_item_costs using ((select public.am_i_platform_admin()));
alter policy scale_quote_costs_admin on public.scale_quote_costs using ((select public.am_i_platform_admin()));
