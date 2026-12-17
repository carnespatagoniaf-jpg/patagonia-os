-- Pruebas de la migración 275 (clave del pago online y tope de consultas de tienda-pago). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000e2751', 'Súper 275', 92751, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000e2752', '00000000-0000-0000-0000-0000000e2751', 'Centro');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000e2753', 'duenio@super275');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2753', '00000000-0000-0000-0000-0000000e2751', '00000000-0000-0000-0000-0000000e2752', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail, sell_online) values
  ('00000000-0000-0000-0000-0000000e2755', '00000000-0000-0000-0000-0000000e2751', '1', 'Yerba', 'unit', 1500, 2000, true);
insert into payment_terminal_credentials (company_id, provider, token_cipher, token_iv, token_last4)
values ('00000000-0000-0000-0000-0000000e2751', 'mp_point', 'x', 'y', '1234');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2753', true);
do $$
begin
  perform public.save_online_store('super-275', 'Súper 275', true, '00000000-0000-0000-0000-0000000e2752', true, true, 1000, null, 0, null, null, null, null, true);
  perform public.save_online_store_payments(array['efectivo', 'online']);
end;
$$;
reset role;

create temp table _p (code text, token text);
grant all on _p to public;

set local role anon;
do $$
declare
  r jsonb;
begin
  -- Online: trae la clave (32 letras). Efectivo: no.
  r := public.store_place_order_pay('super-275', '{"name":"Ana","phone":"1122334455","delivery":"retiro","payment":"online",
    "items":[{"product_id":"00000000-0000-0000-0000-0000000e2755","quantity":1}]}');
  if (r->>'ok')::boolean is not true or coalesce(r->>'pay_token', '') !~ '^[0-9a-f]{32}$' then raise exception 'online sin clave: %', r; end if;
  insert into _p values (r->>'code', r->>'pay_token');
  r := public.store_place_order_pay('super-275', '{"name":"Beto","phone":"1122334466","delivery":"retiro","payment":"efectivo",
    "items":[{"product_id":"00000000-0000-0000-0000-0000000e2755","quantity":1}]}');
  if (r->>'ok')::boolean is not true or r ? 'pay_token' then raise exception 'efectivo con clave: %', r; end if;
  -- Un error de la tienda pasa igual.
  r := public.store_place_order_pay('no-existe-275', '{}');
  if (r->>'ok')::boolean is not false then raise exception 'tienda inexistente tomó el pedido'; end if;
  -- El público no puede usar el tope.
  begin
    perform public.store_payment_throttle('x', 1);
    raise exception 'anon usó el tope';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

set local role service_role;
do $$
declare
  v_code text := (select code from _p);
  v_token text := (select token from _p);
  r jsonb;
  i int;
begin
  r := public.store_order_for_payment('super-275', v_code, v_token);
  if (r->>'ok')::boolean is not true then raise exception 'con la clave no lo encontró: %', r; end if;
  r := public.store_order_for_payment('super-275', v_code, upper(v_token));
  if (r->>'ok')::boolean is not true then raise exception 'la clave en mayúsculas no anduvo: %', r; end if;
  -- Solo con el código (o con otra clave), no.
  r := public.store_order_for_payment('super-275', v_code, '');
  if (r->>'ok')::boolean is not false then raise exception 'lo encontró sin clave'; end if;
  r := public.store_order_for_payment('super-275', v_code, replace(gen_random_uuid()::text, '-', ''));
  if (r->>'ok')::boolean is not false then raise exception 'lo encontró con otra clave'; end if;

  -- Tope: 3 por minuto con esa clave; la 4ª no; otra clave sí.
  for i in 1..3 loop
    if not public.store_payment_throttle('ip:prueba-275', 3) then raise exception 'cortó antes del tope (%)', i; end if;
  end loop;
  if public.store_payment_throttle('ip:prueba-275', 3) then raise exception 'no cortó al pasar el tope'; end if;
  if not public.store_payment_throttle('ip:otra-275', 3) then raise exception 'cortó a otro origen'; end if;
end;
$$;
reset role;

rollback;
