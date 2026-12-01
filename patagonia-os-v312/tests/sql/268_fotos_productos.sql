-- Pruebas de la migración 268 (fotos de productos; pago y franja en la tienda online). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2681', 'Súper 268', 92681, 'full', '{sistema_supermercado}'),
  ('00000000-0000-0000-0000-0000000d2689', 'Otra 268', 92689, 'full', '{}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2682', '00000000-0000-0000-0000-0000000d2681', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2683', 'duenio@super268'),
  ('00000000-0000-0000-0000-0000000d2684', 'cajera@super268');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2683', '00000000-0000-0000-0000-0000000d2681', '00000000-0000-0000-0000-0000000d2682', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2684', '00000000-0000-0000-0000-0000000d2681', '00000000-0000-0000-0000-0000000d2682', 'Cajera', 'cashier');
insert into products (id, company_id, code, name, unit, cost, price_retail, sell_online) values
  ('00000000-0000-0000-0000-0000000d2685', '00000000-0000-0000-0000-0000000d2681', '1', 'Yerba', 'unit', 1500, 2200, true),
  ('00000000-0000-0000-0000-0000000d2686', '00000000-0000-0000-0000-0000000d2689', '1', 'Ajeno', 'unit', 1, 2, true);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2681', '00000000-0000-0000-0000-0000000d2682', '00000000-0000-0000-0000-0000000d2685', 'adjustment', 10, 'Inicial');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2683', true);
do $$
begin
  -- Fotos: solo https; la de otra empresa no se toca.
  begin
    perform public.set_product_images('[{"product_id":"00000000-0000-0000-0000-0000000d2685","url":"http://inseguro/x.jpg"}]');
    raise exception 'aceptó http';
  exception when raise_exception then if sqlerrm = 'aceptó http' then raise; end if;
  end;
  if public.set_product_images('[{"product_id":"00000000-0000-0000-0000-0000000d2685","url":"https://images.openfoodfacts.org/x.jpg"},{"product_id":"00000000-0000-0000-0000-0000000d2686","url":"https://x/y.jpg"}]') <> 1 then
    raise exception 'tocó la foto de otra empresa';
  end if;
  if (select image_url from public.product_images() where product_id = '00000000-0000-0000-0000-0000000d2685') <> 'https://images.openfoodfacts.org/x.jpg' then raise exception 'no guardó la foto'; end if;

  perform public.save_online_store('super-268', 'Súper 268', true, '00000000-0000-0000-0000-0000000d2682', true, true, 1000, null, 0, null, null, null, null, true);
  begin
    perform public.save_online_store_payments(array['efectivo', 'bitcoin']);
    raise exception 'aceptó bitcoin';
  exception when raise_exception then if sqlerrm = 'aceptó bitcoin' then raise; end if;
  end;
  perform public.save_online_store_payments(array['efectivo', 'transferencia']);
end $$;

-- La cajera no carga fotos.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2684', true);
do $$
begin
  begin
    perform public.set_product_images('[{"product_id":"00000000-0000-0000-0000-0000000d2685","url":null}]');
    raise exception 'la cajera cambió fotos';
  exception when raise_exception then if sqlerrm = 'la cajera cambió fotos' then raise; end if;
  end;
end $$;

reset role;
set local role anon;
do $$
declare
  r jsonb;
begin
  r := public.store_public('super-268');
  if (r->'products'->0->>'image') <> 'https://images.openfoodfacts.org/x.jpg' then raise exception 'la tienda no trae la foto: %', r->'products'; end if;
  if r->'store'->'payment_methods' <> '["efectivo", "transferencia"]'::jsonb then raise exception 'medios: %', r->'store'->'payment_methods'; end if;
  -- Tarjeta no la acepta este súper.
  r := public.store_place_order('super-268', '{"name":"Ana","phone":"1144445555","delivery":"retiro","payment":"tarjeta","items":[{"product_id":"00000000-0000-0000-0000-0000000d2685","quantity":2}]}');
  if (r->>'ok')::boolean then raise exception 'aceptó tarjeta'; end if;
  -- Efectivo con $5.000 por un total de $5.400 (2 yerbas + envío $1.000): no hay vuelto que anotar. Por la tarde.
  r := public.store_place_order('super-268', '{"name":"Ana","phone":"1144445555","delivery":"envio","address":"Rivadavia 100","payment":"efectivo","cash_with":10000,"slot":"tarde","items":[{"product_id":"00000000-0000-0000-0000-0000000d2685","quantity":2}]}');
  if not (r->>'ok')::boolean or (r->>'total')::numeric <> 5400 then raise exception 'pedido: %', r; end if;
  -- Franja inválida: no.
  r := public.store_place_order('super-268', '{"name":"Ana","phone":"1144445555","delivery":"retiro","payment":"efectivo","slot":"noche","items":[{"product_id":"00000000-0000-0000-0000-0000000d2685","quantity":1}]}');
  if (r->>'ok')::boolean then raise exception 'aceptó franja noche'; end if;
  -- Sin medio de pago (tienda vieja abierta): se toma igual.
  r := public.store_place_order('super-268', '{"name":"Beto","phone":"1155556666","delivery":"retiro","items":[{"product_id":"00000000-0000-0000-0000-0000000d2685","quantity":1}]}');
  if not (r->>'ok')::boolean then raise exception 'sin medio de pago: %', r; end if;
end $$;

reset role;
do $$
declare
  o record;
begin
  select * into o from customer_orders where customer_phone = '1144445555';
  if o.payment_method <> 'efectivo' or o.delivery_slot <> 'tarde' or o.cash_with <> 10000 then raise exception 'datos del pago: %', o; end if;
  if o.notes not like '%Por la tarde · Paga en efectivo con $10.000 (vuelto $4.600 aprox.)%' then raise exception 'nota: %', o.notes; end if;
  if (select notes from customer_orders where customer_phone = '1155556666') not like '%Paga al recibir%' then raise exception 'nota sin medio'; end if;
end $$;

select 'ok 268_fotos_productos';
rollback;
