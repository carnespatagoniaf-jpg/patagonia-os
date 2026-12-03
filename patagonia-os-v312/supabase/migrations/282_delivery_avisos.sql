-- 282: Delivery etapa 2, aviso al cliente por el WhatsApp del sistema (pedido del dueño 03/12/2026).
-- Cuando el pedido sale con el cadete, al cliente le llega "Tu pedido salió con Juan, tené listos $X" desde el WhatsApp
-- conectado por QR (218). Queda en la cola de whatsapp_messages y lo manda el puente, con su ritmo de envío (277).
-- El texto lo arma la base (no se puede mandar cualquier cosa a cualquier número) y cada pedido se avisa una vez por viaje.

alter table public.customer_orders add column if not exists delivery_notified_trip_id uuid;

-- 1) Celular → número de WhatsApp. Argentina: 549 + área + número, sin 0 ni 15. Otros países: tal cual, con su código.
--    null si no se entiende (mejor no avisar que mandarle a otro).
create or replace function public.delivery_wa_id(p_phone text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  d text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  n text;
  a integer;
begin
  if left(d, 2) = '00' then d := substr(d, 3); end if;
  if left(d, 2) = '54' then
    n := substr(d, 3);
    if left(n, 1) = '9' then n := substr(n, 2); end if;
  elsif length(d) between 10 and 13 and (left(d, 1) = '0' or length(d) = 10 or substr(d, 3, 2) = '15' or substr(d, 4, 2) = '15' or substr(d, 5, 2) = '15') then
    n := d;
  elsif length(d) between 11 and 15 then
    return d; -- de otro país, con su código (por ejemplo 598 de Uruguay)
  else
    return null;
  end if;
  n := ltrim(n, '0');
  -- Con el 15 después del código de área (2 a 4 números): se saca.
  if length(n) = 12 then
    for a in 2..4 loop
      if substr(n, a + 1, 2) = '15' then
        n := left(n, a) || substr(n, a + 3);
        exit;
      end if;
    end loop;
  end if;
  if length(n) <> 10 then return null; end if;
  return '549' || n;
end;
$$;
revoke all on function public.delivery_wa_id(text) from public, anon;
grant execute on function public.delivery_wa_id(text) to authenticated;

-- 2) Plata para el mensaje: $27.000 o $27.000,50.
create or replace function public.delivery_money(p numeric)
returns text
language sql
immutable
set search_path = public
as $$
  select '$' || replace(to_char(trunc(p), 'FM999,999,999,990'), ',', '.')
    || case when p <> trunc(p) then ',' || lpad(((abs(p) - trunc(abs(p))) * 100)::integer::text, 2, '0') else '' end;
$$;
revoke all on function public.delivery_money(numeric) from public, anon, authenticated;

-- 3) Avisar a los clientes de un viaje que su pedido salió. Lo llama el local justo después de delivery_dispatch.
--    Devuelve cuántos quedaron en cola y los que no, con el motivo.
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
  v_number public.whatsapp_numbers%rowtype;
  o record;
  v_wa text;
  v_contact uuid;
  v_chat uuid;
  v_text text;
  v_first text;
  v_collect numeric;
  v_sent integer := 0;
  v_skipped jsonb := '[]'::jsonb;
begin
  select * into v_trip from public.delivery_trips where id = p_trip_id;
  if v_trip.id is null then raise exception 'Viaje inválido'; end if;
  select * into c from public.delivery_caller(v_trip.branch_id);
  if v_trip.company_id <> c.company_id then raise exception 'Viaje inválido'; end if;
  if v_trip.status <> 'en_camino' then raise exception 'Ese viaje ya se rindió'; end if;

  if not public.whatsapp_company_enabled(c.company_id) then
    return jsonb_build_object('sent', 0, 'reason', 'sin_whatsapp', 'skipped', '[]'::jsonb);
  end if;
  -- El WhatsApp por QR del local (o el de toda la empresa), conectado.
  select n.* into v_number
  from public.whatsapp_numbers n
  join public.whatsapp_web_state s on s.number_id = n.id
  where n.company_id = c.company_id and n.active and n.provider = 'web' and s.status = 'conectado'
    and (n.branch_id is null or n.branch_id = v_trip.branch_id)
  order by (n.branch_id is null), n.created_at
  limit 1;
  if v_number.id is null then
    return jsonb_build_object('sent', 0, 'reason', 'whatsapp_desconectado', 'skipped', '[]'::jsonb);
  end if;
  select name into v_company from public.companies where id = c.company_id;

  for o in
    select co.*, coalesce(nullif(btrim(co.customer_phone), ''), cu.phone) as phone
    from public.customer_orders co
    left join public.customers cu on cu.id = co.customer_id
    where co.delivery_trip_id = v_trip.id and co.status = 'en_camino'
    order by co.created_at
    for update of co
  loop
    if o.delivery_notified_trip_id is not distinct from v_trip.id then
      continue;
    end if;
    if nullif(btrim(coalesce(o.phone, '')), '') is null then
      v_skipped := v_skipped || jsonb_build_object('order_id', o.id, 'name', o.customer_name, 'reason', 'sin_telefono');
      continue;
    end if;
    -- Si ya hay un chat con ese celular (últimos 10 números), se usa ese: WhatsApp ya lo conoce.
    select ch.id, ch.wa_id into v_chat, v_wa
    from public.whatsapp_chats ch
    where ch.number_id = v_number.id
      and length(regexp_replace(o.phone, '\D', '', 'g')) >= 10
      and right(ch.wa_id, 10) = right(regexp_replace(o.phone, '\D', '', 'g'), 10)
    order by ch.last_message_at desc
    limit 1;
    if v_chat is null then
      v_wa := public.delivery_wa_id(o.phone);
      if v_wa is null then
        v_skipped := v_skipped || jsonb_build_object('order_id', o.id, 'name', o.customer_name, 'reason', 'telefono_raro');
        continue;
      end if;
      insert into public.whatsapp_contacts (company_id, wa_id, profile_name, customer_id, first_message_at, last_message_at, messages_in)
      values (c.company_id, v_wa, left(o.customer_name, 80), o.customer_id, now(), now(), 0)
      on conflict (company_id, wa_id) do update set customer_id = coalesce(whatsapp_contacts.customer_id, excluded.customer_id)
      returning id into v_contact;
      insert into public.whatsapp_chats (company_id, number_id, contact_id, wa_id, last_message_at, unread)
      values (c.company_id, v_number.id, v_contact, v_wa, now(), 0)
      on conflict (number_id, wa_id) do update set last_message_at = now()
      returning id into v_chat;
    end if;

    v_first := split_part(btrim(o.customer_name), ' ', 1);
    v_collect := coalesce(o.collect_amount, greatest(coalesce(o.total, 0) - coalesce(o.deposit, 0), 0));
    v_text := 'Hola' || case when v_first <> '' then ' ' || v_first else '' end || '! Tu pedido de ' || v_company
      || ' ya salió con ' || v_trip.courier_name || '.'
      || case
           when o.collect_amount is null and o.total is null then ''
           when v_collect > 0 then E'\nTené listos ' || public.delivery_money(v_collect) || ' (efectivo, QR o transferencia).'
           else E'\nYa está pago, no tenés que abonar nada.'
         end
      || case when o.delivery_address is not null then E'\nDirección: ' || o.delivery_address else '' end;

    insert into public.whatsapp_messages (company_id, chat_id, direction, kind, body, status, sent_by)
    values (c.company_id, v_chat, 'out', 'text', left(v_text, 4096), 'queued', c.user_id);
    update public.whatsapp_chats set last_message_at = now(), last_preview = left(v_text, 120) where id = v_chat;
    update public.customer_orders set delivery_notified_trip_id = v_trip.id where id = o.id;
    v_sent := v_sent + 1;
    v_chat := null;
  end loop;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, v_trip.branch_id, c.user_id, 'delivery.notify', 'delivery_trip', v_trip.id::text,
          jsonb_build_object('sent', v_sent, 'skipped', v_skipped));
  return jsonb_build_object('sent', v_sent, 'reason', null, 'skipped', v_skipped);
end;
$$;
revoke all on function public.delivery_notify_trip(uuid) from public, anon;
grant execute on function public.delivery_notify_trip(uuid) to authenticated;

insert into public.schema_migrations (version) values ('282_delivery_avisos') on conflict do nothing;
