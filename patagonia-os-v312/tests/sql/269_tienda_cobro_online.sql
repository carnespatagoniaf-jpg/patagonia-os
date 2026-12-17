-- Pruebas de la migración 269 (cobro online con Mercado Pago en la tienda online). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000e2691', 'Súper 269', 92691, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000e2692', '00000000-0000-0000-0000-0000000e2691', 'Centro');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000e2693', 'duenio@super269');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2693', '00000000-0000-0000-0000-0000000e2691', '00000000-0000-0000-0000-0000000e2692', 'Dueño', 'owner');
insert into products (id, company_id, code, name, unit, cost, price_retail, sell_online) values
  ('00000000-0000-0000-0000-0000000e2695', '00000000-0000-0000-0000-0000000e2691', '1', 'Yerba', 'unit', 1500, 2000, true);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000e2691', '00000000-0000-0000-0000-0000000e2692', '00000000-0000-0000-0000-0000000e2695', 'adjustment', 50, 'Inicial');

create temp table _o (code text, id uuid, token text);
grant all on _o to public;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2693', true);
do $$
begin
  perform public.save_online_store('super-269', 'Súper 269', true, '00000000-0000-0000-0000-0000000e2692', true, true, 1000, null, 0, null, null, null, null, true);
  if public.online_store_has_mp() then raise exception 'dice que tiene Mercado Pago sin clave'; end if;
  -- Sin la cuenta de Mercado Pago conectada no se puede activar.
  begin
    perform public.save_online_store_payments(array['efectivo', 'online']);
    raise exception 'activó online sin cuenta';
  exception when raise_exception then if sqlerrm = 'activó online sin cuenta' then raise; end if;
  end;
end;
$$;
reset role;

insert into payment_terminal_credentials (company_id, provider, token_cipher, token_iv, token_last4)
values ('00000000-0000-0000-0000-0000000e2691', 'mp_point', 'x', 'y', '1234');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2693', true);
do $$
begin
  if not public.online_store_has_mp() then raise exception 'no ve la cuenta de Mercado Pago'; end if;
  perform public.save_online_store_payments(array['efectivo', 'online']);
end;
$$;
reset role;

set local role anon;
do $$
declare
  r jsonb;
begin
  if not (public.store_public('super-269')->'store'->'payment_methods') ? 'online' then raise exception 'la tienda no ofrece pagar online'; end if;
  -- 3 yerbas = $6.000 de lista; el cliente vio $5.000 con ofertas: se cobra eso.
  r := public.store_place_order('super-269', '{"name":"Ana","phone":"1122334455","delivery":"retiro","payment":"online","expected_total":5000,
    "items":[{"product_id":"00000000-0000-0000-0000-0000000e2695","quantity":3}]}');
  if (r->>'ok')::boolean is not true or (r->>'pay_amount')::numeric <> 5000 then raise exception 'pedido online mal: %', r; end if;
  insert into _o values (r->>'code', null);
  -- Más que el de lista: se cobra el de lista. Menos de la mitad: la mitad.
  r := public.store_place_order('super-269', '{"name":"Beto","phone":"1122334466","delivery":"retiro","payment":"online","expected_total":99999,
    "items":[{"product_id":"00000000-0000-0000-0000-0000000e2695","quantity":1}]}');
  if (r->>'pay_amount')::numeric <> 2000 then raise exception 'no topeó al total: %', r; end if;
  r := public.store_place_order('super-269', '{"name":"Caro","phone":"1122334477","delivery":"retiro","payment":"online","expected_total":10,
    "items":[{"product_id":"00000000-0000-0000-0000-0000000e2695","quantity":1}]}');
  if (r->>'pay_amount')::numeric <> 1000 then raise exception 'cobró menos de la mitad: %', r; end if;
  -- Los otros medios siguen igual, sin pago online.
  r := public.store_place_order('super-269', '{"name":"Dani","phone":"1122334488","delivery":"retiro","payment":"efectivo",
    "items":[{"product_id":"00000000-0000-0000-0000-0000000e2695","quantity":1}]}');
  if r ? 'pay_amount' and r->>'pay_amount' is not null then raise exception 'efectivo con pago online: %', r; end if;
  -- Lo que solo llama la Edge Function no lo llama el público.
  begin
    perform public.store_set_online_payment(gen_random_uuid(), '1', 'approved', 1);
    raise exception 'anon marcó un pago';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.store_order_for_payment('super-269', 'X', 'Y');
    raise exception 'anon leyó un pedido';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

update _o set (id, token) = (select id, pay_token from customer_orders where public_code = _o.code and company_id = '00000000-0000-0000-0000-0000000e2691');

set local role service_role;
do $$
declare
  v_id uuid := (select id from _o);
  v_code text := (select code from _o);
  r jsonb;
  o record;
begin
  -- Desde la 275 hace falta la clave del pago.
  r := public.store_order_for_payment('super-269', lower(v_code), (select token from _o));
  if (r->>'order_id')::uuid <> v_id or r->>'pay_status' <> 'pendiente' or (r->>'pay_amount')::numeric <> 5000 then raise exception 'pedido a cobrar mal: %', r; end if;
  select * into o from customer_orders where id = v_id;
  if o.notes not like '%PAGO ONLINE pendiente ($5.000)%' or o.deposit <> 0 then raise exception 'nota inicial mal: %', o.notes; end if;

  if public.store_set_online_payment(v_id, '11', 'rejected', 5000) <> 'rechazado' then raise exception 'no quedó rechazado'; end if;
  if public.store_set_online_payment(v_id, '12', 'approved', 4000) <> 'rechazado' then raise exception 'aprobó un pago de menos'; end if;
  if public.store_set_online_payment(v_id, '13', 'approved', 5000) <> 'aprobado' then raise exception 'no aprobó'; end if;
  select * into o from customer_orders where id = v_id;
  if o.deposit <> 5000 or o.mp_payment_id <> '13' or o.online_paid_at is null or o.notes not like '%PAGÓ ONLINE $5.000 (Mercado Pago)%' then
    raise exception 'aprobado mal: % % %', o.deposit, o.mp_payment_id, o.notes;
  end if;
  -- Un intento rechazado después, o la devolución de OTRO pago, no lo pisan.
  if public.store_set_online_payment(v_id, '14', 'rejected', 5000) <> 'aprobado' then raise exception 'un rechazo pisó el aprobado'; end if;
  if public.store_set_online_payment(v_id, '14', 'refunded', 5000) <> 'aprobado' then raise exception 'la devolución de otro pago lo cambió'; end if;
  if public.store_set_online_payment(v_id, '13', 'approved', 5000) <> 'aprobado' then raise exception 'repetir el aviso cambió algo'; end if;
  if (select count(*) from audit_log where entity_id = v_id::text and action = 'store.online_payment') <> 2 then raise exception 'registro de cambios mal'; end if;
  if public.store_set_online_payment(v_id, '13', 'refunded', 5000) <> 'devuelto' then raise exception 'no quedó devuelto'; end if;
  select * into o from customer_orders where id = v_id;
  if o.deposit <> 0 or o.notes not like '%PAGO ONLINE DEVUELTO%' then raise exception 'devuelto mal: %', o.notes; end if;
  -- Un pedido que no es online no se toca.
  begin
    perform public.store_set_online_payment((select id from customer_orders where customer_name = 'Dani' and company_id = '00000000-0000-0000-0000-0000000e2691'), '1', 'approved', 2000);
    raise exception 'marcó un pedido en efectivo';
  exception when raise_exception then if sqlerrm = 'marcó un pedido en efectivo' then raise; end if;
  end;
end;
$$;
reset role;

-- Si se desconecta la cuenta, la tienda deja de ofrecerlo y no lo acepta.
delete from payment_terminal_credentials where company_id = '00000000-0000-0000-0000-0000000e2691';
set local role anon;
do $$
declare r jsonb;
begin
  if (public.store_public('super-269')->'store'->'payment_methods') ? 'online' then raise exception 'sigue ofreciendo online sin cuenta'; end if;
  r := public.store_place_order('super-269', '{"name":"Eli","phone":"1122334499","delivery":"retiro","payment":"online",
    "items":[{"product_id":"00000000-0000-0000-0000-0000000e2695","quantity":1}]}');
  if (r->>'ok')::boolean then raise exception 'tomó un pedido online sin cuenta'; end if;
end;
$$;
reset role;

rollback;
