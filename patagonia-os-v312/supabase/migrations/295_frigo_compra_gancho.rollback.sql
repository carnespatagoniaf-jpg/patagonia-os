-- Deshace 295. OJO: antes, anular desde Frigorífico → Compra en el gancho las compras cargadas (si quedan, el
-- rollback se frena para no dejar medias sin origen).
do $$
begin
  if exists (select 1 from public.frigo_dts where origin_kind = 'compra') then
    raise exception 'Hay compras en el gancho cargadas: anulalas antes de deshacer la 295';
  end if;
end
$$;

drop trigger if exists purchases_frigo_guard on public.purchases;
drop trigger if exists purchase_items_frigo_guard on public.purchase_items;
drop function if exists public.purchases_frigo_guard();
drop function if exists public.frigo_buy_medias(uuid, uuid, date, text, text, numeric, numeric, numeric, jsonb, text);
drop function if exists public.frigo_void_compra(uuid, text);

alter table public.frigo_medias drop constraint if exists frigo_medias_tropa_check;
alter table public.frigo_medias drop column if exists ext_garron;
alter table public.frigo_dts drop constraint if exists frigo_dts_origin_kind_check;
drop index if exists public.frigo_dts_purchase_idx;
alter table public.frigo_dts drop column if exists purchase_id, drop column if exists supplier_id, drop column if exists origin_kind;

-- frigo_set_dt_owner y frigo_create_salida: volver a aplicar sus definiciones de la 248 (secciones 4 y 6).
-- frigo_media_description queda sin uso después de eso:
-- drop function if exists public.frigo_media_description(uuid);

delete from public.schema_migrations where version = '295_frigo_compra_gancho';
