-- Deshace 297: borra costos de balanzas y de ventas, y la fecha de venta.
drop function if exists public.scale_update_seller(uuid, text, text);
drop function if exists public.scale_set_quote_status(uuid, text, text, date);
drop function if exists public.scale_set_quote_cost(uuid, numeric);
drop function if exists public.scale_set_item_cost(uuid, numeric);
drop function if exists public.scale_estimated_cost(uuid);
drop function if exists public.scale_require_platform_admin();
drop table if exists public.scale_quote_costs;
drop table if exists public.scale_item_costs;
alter table public.scale_quotes drop column if exists sold_at;
-- Vuelve la función de estado de 296.
create or replace function public.scale_set_quote_status(p_id uuid, p_status text, p_note text)
returns void language plpgsql security definer set search_path = public
as $$
begin
  perform public.scale_require_manager();
  update public.scale_quotes set status = p_status, status_note = trim(coalesce(p_note, '')) where id = p_id;
  if not found then raise exception 'No se encontró ese presupuesto.'; end if;
end $$;
revoke execute on function public.scale_set_quote_status(uuid, text, text) from public, anon;
grant execute on function public.scale_set_quote_status(uuid, text, text) to authenticated;
