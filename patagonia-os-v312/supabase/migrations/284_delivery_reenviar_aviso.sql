-- 284: Delivery, avisar o reenviar el aviso de UN pedido que ya salió (pedido del dueño 03/12/2026: "quiero que lo pueda
-- hacer la cajera"). Si el pedido salió sin celular, la cajera lo carga ahí mismo y se manda el aviso de la 282.

create or replace function public.delivery_notify_order(p_order_id uuid, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_order public.customer_orders%rowtype;
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  r jsonb;
begin
  select * into v_order from public.customer_orders where id = p_order_id for update;
  if v_order.id is null then raise exception 'Pedido inválido'; end if;
  select * into c from public.delivery_caller(v_order.branch_id);
  if v_order.company_id <> c.company_id then raise exception 'Pedido inválido'; end if;
  if v_order.status <> 'en_camino' or v_order.delivery_trip_id is null then
    raise exception 'Solo se avisa a los pedidos que están en camino';
  end if;

  if v_phone is not null then
    if length(v_phone) > 40 then raise exception 'El celular es muy largo'; end if;
    if public.delivery_wa_id(v_phone) is null then
      raise exception 'Ese celular no se entiende: poné el código de área (por ejemplo 11 5555-0000)';
    end if;
    update public.customer_orders set customer_phone = v_phone, updated_at = now() where id = v_order.id;
  end if;

  -- Se puede volver a avisar: se borra la marca de "ya avisado" solo de este pedido y se usa el aviso del viaje.
  update public.customer_orders set delivery_notified_trip_id = null where id = v_order.id;
  r := public.delivery_notify_trip(v_order.delivery_trip_id);
  return jsonb_build_object(
    'sent', case when exists (select 1 from public.customer_orders where id = v_order.id and delivery_notified_trip_id = v_order.delivery_trip_id) then 1 else 0 end,
    'reason', r->'reason',
    'skipped', coalesce((select jsonb_agg(x) from jsonb_array_elements(r->'skipped') x where x->>'order_id' = v_order.id::text), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.delivery_notify_order(uuid, text) from public, anon;
grant execute on function public.delivery_notify_order(uuid, text) to authenticated;

insert into public.schema_migrations (version) values ('284_delivery_reenviar_aviso') on conflict do nothing;
