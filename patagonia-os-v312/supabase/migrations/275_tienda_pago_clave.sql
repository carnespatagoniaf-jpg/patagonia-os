-- Auditoría del 02/12/2026, tanda 5 (A-03): el cobro online de la tienda deja de depender solo del código de 6.
--
-- 1) Clave del pago. Hasta ahora la Edge Function tienda-pago encontraba el pedido por tienda + código de 6 letras
--    (16 millones de combinaciones por tienda): probando códigos se podía ver el importe de un pedido ajeno o armarle
--    el link de pago. El código corto queda igual (es el que el cliente le dicta al negocio por WhatsApp), pero cada
--    pedido con pago online lleva además una clave larga y al azar (pay_token, 32 letras) que solo viaja en el link
--    de pago del propio cliente. Sin esa clave, tienda-pago no lo encuentra.
-- 2) Tope de consultas. store_payment_throttle cuenta los pedidos a tienda-pago por origen y corta si son muchos
--    en un minuto, para que nadie use la función para martillar a Mercado Pago.
--
-- En producción no hay ningún pedido con pago online todavía: no hay pedidos viejos sin clave.

alter table public.customer_orders add column if not exists pay_token text;
create unique index if not exists customer_orders_pay_token on public.customer_orders (pay_token) where pay_token is not null;

-- Todo pedido con pago online nace con su clave (sin tocar store_place_order).
create or replace function public.customer_orders_pay_token()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.payment_method = 'online' and new.pay_token is null then
    new.pay_token := replace(gen_random_uuid()::text, '-', '');
  end if;
  return new;
end;
$$;
drop trigger if exists customer_orders_pay_token on public.customer_orders;
create trigger customer_orders_pay_token before insert or update of payment_method on public.customer_orders
  for each row execute function public.customer_orders_pay_token();

-- La tienda pide el pedido por acá: es store_place_order más la clave del pago para armar el link del cliente.
create or replace function public.store_place_order_pay(p_slug text, p_order jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb := public.store_place_order(p_slug, p_order);
  v_token text;
begin
  if coalesce((v_result->>'ok')::boolean, false) and v_result ? 'code' then
    select o.pay_token into v_token
    from public.customer_orders o
    join public.online_stores s on s.company_id = o.company_id
    where s.slug = lower(btrim(coalesce(p_slug, ''))) and o.public_code = v_result->>'code' and o.source = 'online'
    order by o.created_at desc
    limit 1;
    if v_token is not null then v_result := v_result || jsonb_build_object('pay_token', v_token); end if;
  end if;
  return v_result;
end;
$$;
revoke all on function public.store_place_order_pay(text, jsonb) from public;
grant execute on function public.store_place_order_pay(text, jsonb) to anon, authenticated;

-- Para la Edge Function: el pedido a cobrar, por tienda + código + clave.
drop function if exists public.store_order_for_payment(text, text);
create or replace function public.store_order_for_payment(p_slug text, p_code text, p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store public.online_stores%rowtype;
  v_order public.customer_orders%rowtype;
begin
  select * into v_store from public.online_stores where slug = lower(btrim(coalesce(p_slug, '')));
  if v_store.company_id is null then return jsonb_build_object('ok', false, 'error', 'No encontramos el pedido.'); end if;
  select * into v_order from public.customer_orders
  where company_id = v_store.company_id and public_code = upper(btrim(coalesce(p_code, ''))) and source = 'online'
    and pay_token is not null and pay_token = lower(btrim(coalesce(p_token, '')));
  if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'No encontramos el pedido.'); end if;
  return jsonb_build_object('ok', true, 'order_id', v_order.id, 'company_id', v_order.company_id, 'store_name', v_store.name,
    'store_active', v_store.active, 'code', v_order.public_code, 'status', v_order.status, 'payment_method', v_order.payment_method,
    'pay_status', v_order.online_pay_status, 'pay_amount', v_order.online_pay_amount, 'customer_name', v_order.customer_name,
    'created_at', v_order.created_at);
end;
$$;
revoke all on function public.store_order_for_payment(text, text, text) from public, anon, authenticated;
grant execute on function public.store_order_for_payment(text, text, text) to service_role;

-- 2) Tope de consultas -------------------------------------------------------------------------------------------
create table if not exists public.store_payment_hits (
  key text not null,
  at timestamptz not null default now()
);
create index if not exists store_payment_hits_key_at on public.store_payment_hits (key, at);
alter table public.store_payment_hits enable row level security;
revoke all on public.store_payment_hits from anon, authenticated;
drop trigger if exists zz_accountant_readonly on public.store_payment_hits;
create trigger zz_accountant_readonly before insert or update or delete on public.store_payment_hits
  for each statement execute function public.accountant_readonly_guard();

-- true = puede seguir. Anota el pedido y borra lo viejo de esa clave.
create or replace function public.store_payment_throttle(p_key text, p_max integer default 20)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := left(coalesce(nullif(btrim(p_key), ''), 'sin-origen'), 100);
  v_count integer;
begin
  delete from public.store_payment_hits where key = v_key and at < now() - interval '1 minute';
  select count(*) into v_count from public.store_payment_hits where key = v_key;
  if v_count >= greatest(coalesce(p_max, 20), 1) then return false; end if;
  insert into public.store_payment_hits (key) values (v_key);
  -- De vez en cuando, lo viejo de todos.
  if random() < 0.01 then delete from public.store_payment_hits where at < now() - interval '10 minutes'; end if;
  return true;
end;
$$;
revoke all on function public.store_payment_throttle(text, integer) from public, anon, authenticated;
grant execute on function public.store_payment_throttle(text, integer) to service_role;

insert into public.schema_migrations (version) values ('275_tienda_pago_clave') on conflict do nothing;
