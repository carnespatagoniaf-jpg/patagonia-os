-- Deshace 296 (presupuestos de balanzas). Borra la lista de precios y TODOS los presupuestos.
drop table if exists public.scale_quotes;
drop table if exists public.scale_price_list;
drop function if exists public.scale_touch_updated_at();
drop function if exists public.can_manage_scale_quotes();
drop function if exists public.am_i_scale_seller();
drop table if exists public.scale_sellers;
