-- 285: Pedidos, más avisos por el WhatsApp del sistema (pedido del dueño 03/12/2026, mejoras 5 de Pedidos):
--  * "Tu pedido está listo para retirar" cuando se marca listo un pedido que se retira en el local.
--  * "¡Gracias por tu compra!" cuando el cadete entrega un envío al que ya se le avisó que salió.
-- El "salió" (282) pasa a usar el mismo armado de cola (delivery_queue_whatsapp), sin cambiar lo que hace.

alter table public.customer_orders add column if not exists ready_notified_at timestamptz;
alter table public.customer_orders add column if not exists thanks_notified_at timestamptz;

-- 1) Deja en la cola del WhatsApp por QR de la empresa (el del local o el de toda la empresa, conectado) un mensaje para
--    el cliente del pedido. Devuelve null si quedó en cola, o el motivo: sin_whatsapp, whatsapp_desconectado,
--    sin_telefono, telefono_raro. Interna: la llaman las funciones de avisos, que ya revisaron quién llama.
create or replace function public.delivery_queue_whatsapp(p_order public.customer_orders, p_text text, p_user uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_number public.whatsapp_numbers%rowtype;
  v_phone text;
  v_wa text;
  v_contact uuid;
  v_chat uuid;
begin
  if not public.whatsapp_company_enabled(p_order.company_id) then return 'sin_whatsapp'; end if;
  select n.* into v_number
  from public.whatsapp_numbers n
  join public.whatsapp_web_state s on s.number_id = n.id
  where n.company_id = p_order.company_id and n.active and n.provider = 'web' and s.status = 'conectado'
    and (n.branch_id is null or n.branch_id = p_order.branch_id)
  order by (n.branch_id is null), n.created_at
  limit 1;
  if v_number.id is null then return 'whatsapp_desconectado'; end if;

  v_phone := nullif(btrim(coalesce(p_order.customer_phone, '')), '');
  if v_phone is null and p_order.customer_id is not null then
    select nullif(btrim(coalesce(cu.phone, '')), '') into v_phone from public.customers cu where cu.id = p_order.customer_id;
  end if;
  if v_phone is null then return 'sin_telefono'; end if;

  -- Si ya hay un chat con ese celular (últimos 10 números), se usa ese: WhatsApp ya lo conoce.
  select ch.id into v_chat
  from public.whatsapp_chats ch
  where ch.number_id = v_number.id
    and length(regexp_replace(v_phone, '\D', '', 'g')) >= 10
    and right(ch.wa_id, 10) = right(regexp_replace(v_phone, '\D', '', 'g'), 10)
  order by ch.last_message_at desc
  limit 1;
  if v_chat is null then
    v_wa := public.delivery_wa_id(v_phone);
    if v_wa is null then return 'telefono_raro'; end if;
    insert into public.whatsapp_contacts (company_id, wa_id, profile_name, customer_id, first_message_at, last_message_at, messages_in)
    values (p_order.company_id, v_wa, left(p_order.customer_name, 80), p_order.customer_id, now(), now(), 0)
    on conflict (company_id, wa_id) do update set customer_id = coalesce(whatsapp_contacts.customer_id, excluded.customer_id)
    returning id into v_contact;
    insert into public.whatsapp_chats (company_id, number_id, contact_id, wa_id, last_message_at, unread)
    values (p_order.company_id, v_number.id, v_contact, v_wa, now(), 0)
    on conflict (number_id, wa_id) do update set last_message_at = now()
    returning id into v_chat;
  end if;

  insert into public.whatsapp_messages (company_id, chat_id, direction, kind, body, status, sent_by)
  values (p_order.company_id, v_chat, 'out', 'text', left(p_text, 4096), 'queued', p_user);
  update public.whatsapp_chats set last_message_at = now(), last_preview = left(p_text, 120) where id = v_chat;
  return null;
end;
$$;
revoke all on function public.delivery_queue_whatsapp(public.customer_orders, text, uuid) from public, anon, authenticated;

-- Nombre de pila para el saludo ("Hola Marta!").
create or replace function public.order_greeting(p_name text)
returns text
language sql
immutable
set search_path = public
as $$
  select 'Hola' || case when split_part(btrim(coalesce(p_name, '')), ' ', 1) <> '' then ' ' || split_part(btrim(p_name), ' ', 1) else '' end || '!';
$$;
revoke all on function public.order_greeting(text) from public, anon, authenticated;

-- 2) "Salió con el cadete" (282), igual que antes pero con la cola de arriba.
create or replace function public.delivery_notify_trip(p_trip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_trip public.delivery_trips%rowtype;
  v_company text;
  o public.customer_orders%rowtype;
  v_text text;
  v_collect numeric;
  v_why text;
  v_sent integer := 0;
  v_skipped jsonb := '[]'::jsonb;
begin
  select * into v_trip from public.delivery_trips where id = p_trip_id;
  if v_trip.id is null then raise exception 'Viaje inválido'; end if;
  select * into c from public.delivery_caller(v_trip.branch_id);
  if v_trip.company_id <> c.company_id then raise exception 'Viaje inválido'; end if;
  if v_trip.status <> 'en_camino' then raise exception 'Ese viaje ya se rindió'; end if;
  select name into v_company from public.companies where id = c.company_id;

  for o in
    select * from public.customer_orders co
    where co.delivery_trip_id = v_trip.id and co.status = 'en_camino'
    order by co.created_at
    for update
  loop
    if o.delivery_notified_trip_id is not distinct from v_trip.id then continue; end if;
    v_collect := coalesce(o.collect_amount, greatest(coalesce(o.total, 0) - coalesce(o.deposit, 0), 0));
    v_text := public.order_greeting(o.customer_name) || ' Tu pedido de ' || v_company || ' ya salió con ' || v_trip.courier_name || '.'
      || case
           when o.collect_amount is null and o.total is null then ''
           when v_collect > 0 then E'\nTené listos ' || public.delivery_money(v_collect) || ' (efectivo, QR o transferencia).'
           else E'\nYa está pago, no tenés que abonar nada.'
         end
      || case when o.delivery_address is not null then E'\nDirección: ' || o.delivery_address else '' end;
    v_why := public.delivery_queue_whatsapp(o, v_text, c.user_id);
    if v_why in ('sin_whatsapp', 'whatsapp_desconectado') then
      return jsonb_build_object('sent', v_sent, 'reason', v_why, 'skipped', v_skipped);
    elsif v_why is not null then
      v_skipped := v_skipped || jsonb_build_object('order_id', o.id, 'name', o.customer_name, 'reason', v_why);
      continue;
    end if;
    update public.customer_orders set delivery_notified_trip_id = v_trip.id where id = o.id;
    v_sent := v_sent + 1;
  end loop;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_trip.branch_id, c.user_id, 'delivery.notify', 'delivery_trip', v_trip.id::text,
          jsonb_build_object('sent', v_sent, 'skipped', v_skipped));
  return jsonb_build_object('sent', v_sent, 'reason', null, 'skipped', v_skipped);
end;
$$;
revoke all on function public.delivery_notify_trip(uuid) from public, anon;
grant execute on function public.delivery_notify_trip(uuid) to authenticated;

-- 3) "Listo para retirar": pedido que se retira en el local, ya marcado listo. Lo llama la web al marcarlo listo
--    (y el botón para volver a avisar). Devuelve {sent, reason}.
create or replace function public.order_notify_ready(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_order public.customer_orders%rowtype;
  v_company text;
  v_branch text;
  v_due numeric;
  v_text text;
  v_why text;
begin
  select * into v_order from public.customer_orders where id = p_order_id for update;
  if v_order.id is null then raise exception 'Pedido inválido'; end if;
  select * into c from public.orders_caller(v_order.branch_id);
  if v_order.company_id <> c.company_id then raise exception 'Pedido inválido'; end if;
  if v_order.status <> 'listo' then raise exception 'El aviso de "listo" es para los pedidos que están listos'; end if;
  if coalesce(v_order.delivery, 'retiro') = 'envio' then raise exception 'Los envíos se avisan cuando salen con el cadete'; end if;

  select name into v_company from public.companies where id = c.company_id;
  select name into v_branch from public.branches where id = v_order.branch_id;
  v_due := case when v_order.total is null then null else greatest(v_order.total - coalesce(v_order.deposit, 0), 0) end;
  v_text := public.order_greeting(v_order.customer_name) || ' Tu pedido de ' || v_company || ' ya está listo para retirar'
    || case when (select count(*) from public.branches b where b.company_id = c.company_id) > 1 and v_branch is not null
            then ' en ' || v_branch else '' end || '.'
    || case
         when v_due is null then ''
         when v_due > 0 then E'\nTe queda por pagar ' || public.delivery_money(v_due) || '.'
         else E'\nYa está pago.'
       end;
  v_why := public.delivery_queue_whatsapp(v_order, v_text, c.user_id);
  if v_why is not null then
    return jsonb_build_object('sent', 0, 'reason', v_why);
  end if;
  update public.customer_orders set ready_notified_at = now() where id = v_order.id;
  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_order.branch_id, c.user_id, 'order.notify_ready', 'customer_order', v_order.id::text, '{}'::jsonb);
  return jsonb_build_object('sent', 1, 'reason', null);
end;
$$;
revoke all on function public.order_notify_ready(uuid) from public, anon;
grant execute on function public.order_notify_ready(uuid) to authenticated;

-- 4) Marcar una entrega (278) + "¡Gracias por tu compra!" si a ese pedido ya se le avisó que salió en este viaje
--    (o sea, el local usa los avisos). Una sola vez por pedido. Si el WhatsApp falla, la entrega se marca igual.
create or replace function public.delivery_mark_core(p_order public.customer_orders, p_result text, p_method text, p_amount numeric, p_user uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amount numeric(14, 2);
  v_company text;
begin
  if p_order.status <> 'en_camino' then raise exception 'Esa entrega ya está marcada'; end if;
  if p_result is null or p_result not in ('entregado', 'no_estaba') then raise exception 'Resultado inválido'; end if;

  if p_result = 'entregado' then
    if coalesce(p_order.collect_amount, 0) > 0 then
      if p_method is null or p_method not in ('efectivo', 'qr', 'transferencia') then raise exception 'Elegí cómo pagó'; end if;
    elsif p_method is null then
      p_method := 'ya_pago';
    elsif p_method not in ('efectivo', 'qr', 'transferencia', 'ya_pago') then
      raise exception 'Elegí cómo pagó';
    end if;
    v_amount := case when p_method = 'ya_pago' then 0 else round(coalesce(p_amount, p_order.collect_amount, 0), 2) end;
    if v_amount < 0 or v_amount > 100000000 then raise exception 'Monto inválido'; end if;
    update public.customer_orders
    set status = 'entregado', delivery_result = 'entregado', collected_method = p_method, collected_amount = v_amount,
        delivered_at = now(), status_changed_at = now(), updated_at = now()
    where id = p_order.id;

    if p_order.thanks_notified_at is null and p_order.delivery_notified_trip_id is not null
       and p_order.delivery_notified_trip_id = p_order.delivery_trip_id then
      select name into v_company from public.companies where id = p_order.company_id;
      begin
        if public.delivery_queue_whatsapp(p_order,
             '¡Gracias por tu compra' || case when split_part(btrim(coalesce(p_order.customer_name, '')), ' ', 1) <> ''
               then ', ' || split_part(btrim(p_order.customer_name), ' ', 1) else '' end
             || '! Cualquier cosa escribinos por acá. ' || v_company, p_user) is null then
          update public.customer_orders set thanks_notified_at = now() where id = p_order.id;
        end if;
      exception when others then
        null; -- el aviso nunca frena la entrega
      end;
    end if;
  else
    -- No estaba: vuelve al local listo para salir otra vez (queda en el viaje para la rendición).
    update public.customer_orders
    set status = 'listo', delivery_result = 'no_estaba', collected_method = null, collected_amount = null,
        delivered_at = null, status_changed_at = now(), updated_at = now()
    where id = p_order.id;
  end if;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (p_order.company_id, p_order.branch_id, p_user, 'delivery.mark', 'customer_order', p_order.id::text,
          jsonb_build_object('status', p_order.status),
          jsonb_build_object('result', p_result, 'method', p_method, 'amount', v_amount, 'trip', p_order.delivery_trip_id));
  return p_result;
end;
$$;
revoke all on function public.delivery_mark_core(public.customer_orders, text, text, numeric, uuid) from public, anon, authenticated;

insert into public.schema_migrations (version) values ('285_pedidos_avisos_listo_gracias') on conflict do nothing;
