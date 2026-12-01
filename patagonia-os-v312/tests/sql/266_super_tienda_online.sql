-- Pruebas de la migración 266 (tienda online). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2661', 'Súper 266', 92661, 'full', '{sistema_supermercado}'),
  ('00000000-0000-0000-0000-0000000d2671', 'Carnicería 266', 92671, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2662', '00000000-0000-0000-0000-0000000d2661', 'Centro'),
  ('00000000-0000-0000-0000-0000000d2672', '00000000-0000-0000-0000-0000000d2671', 'Local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2663', 'duenio@super266'),
  ('00000000-0000-0000-0000-0000000d2669', 'cajera@super266'),
  ('00000000-0000-0000-0000-0000000d2673', 'duenio@carni266');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2663', '00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2662', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2669', '00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2662', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d2673', '00000000-0000-0000-0000-0000000d2671', '00000000-0000-0000-0000-0000000d2672', 'Dueño', 'owner');
insert into product_categories (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2664', '00000000-0000-0000-0000-0000000d2661', 'Almacén');
insert into products (id, company_id, code, name, unit, cost, price_retail, category_id) values
  ('00000000-0000-0000-0000-0000000d2665', '00000000-0000-0000-0000-0000000d2661', '1', 'Yerba', 'unit', 1500, 2200, '00000000-0000-0000-0000-0000000d2664'),
  ('00000000-0000-0000-0000-0000000d2666', '00000000-0000-0000-0000-0000000d2661', '2', 'Arroz', 'unit', 800, 1200, '00000000-0000-0000-0000-0000000d2664'),
  ('00000000-0000-0000-0000-0000000d2667', '00000000-0000-0000-0000-0000000d2661', '3', 'Asado', 'kg', 7000, 10000, null),
  ('00000000-0000-0000-0000-0000000d2668', '00000000-0000-0000-0000-0000000d2661', '4', 'Oculto', 'unit', 1, 500, null);
insert into inventory_movements (company_id, branch_id, product_id, movement_type, quantity, reason) values
  ('00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2662', '00000000-0000-0000-0000-0000000d2665', 'adjustment', 10, 'Inicial'),
  ('00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2662', '00000000-0000-0000-0000-0000000d2667', 'adjustment', 20, 'Inicial');

set local role authenticated;
-- Una carnicería (sin Sistema Supermercado) no arma tienda.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2673', true);
do $$
begin
  begin
    perform public.save_online_store('carni', 'Carni', true, '00000000-0000-0000-0000-0000000d2672', true, false, 0, null, 0, null, null, null, null, true);
    raise exception 'la carnicería armó tienda';
  exception when raise_exception then if sqlerrm = 'la carnicería armó tienda' then raise; end if;
  end;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2663', true);
do $$
begin
  -- Link reservado o mal escrito: no.
  begin
    perform public.save_online_store('admin', 'Súper', true, '00000000-0000-0000-0000-0000000d2662', true, true, 1500, 30000, 5000, 'Centro y Norte', 'Lun a Sáb 8 a 21', '11 5555-1234', 'Hola', true);
    raise exception 'aceptó un link reservado';
  exception when raise_exception then if sqlerrm = 'aceptó un link reservado' then raise; end if;
  end;
  -- Retiro y envío ($1.500, gratis desde $30.000), mínimo $3.000. Activa: prende Pedidos.
  perform public.save_online_store('Super-266', 'Súper 266', true, '00000000-0000-0000-0000-0000000d2662', true, true, 1500, 30000, 3000, 'Centro', 'Lun a Sáb 8 a 21', '11 5555-1234', null, true);
  if (select slug from online_stores where company_id = '00000000-0000-0000-0000-0000000d2661') <> 'super-266' then raise exception 'no pasó el link a minúsculas'; end if;
  if (select whatsapp from online_stores where company_id = '00000000-0000-0000-0000-0000000d2661') <> '1155551234' then raise exception 'no limpió el WhatsApp'; end if;
  if not (select features @> array['pedidos', 'pedidos_tienda'] from companies where id = '00000000-0000-0000-0000-0000000d2661') then raise exception 'no prendió Pedidos'; end if;
  -- Productos a la tienda: el rubro Almacén y el asado (el "Oculto" no).
  if public.set_products_online(null, '00000000-0000-0000-0000-0000000d2664', false, true) <> 2 then raise exception 'no marcó el rubro'; end if;
  perform public.set_products_online(array['00000000-0000-0000-0000-0000000d2667'::uuid], null, false, true);
  if (select count(*) from public.online_product_ids()) <> 3 then raise exception 'online_product_ids'; end if;
end $$;

-- El cliente, sin usuario.
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare
  r jsonb;
begin
  r := public.store_public('SUPER-266');
  if not (r->>'ok')::boolean then raise exception 'no abrió la tienda'; end if;
  -- Arroz sin stock no aparece (hide_out_of_stock); el oculto tampoco.
  if jsonb_array_length(r->'products') <> 2 then raise exception 'productos: %', r->'products'; end if;
  if (r->'store'->>'delivery_fee')::numeric <> 1500 then raise exception 'envío: %', r->'store'; end if;
  if jsonb_array_length(r->'categories') <> 1 then raise exception 'rubros: %', r->'categories'; end if;
  if (public.store_public('no-existe')->>'ok')::boolean then raise exception 'abrió una tienda que no existe'; end if;

  -- Debajo del mínimo: no.
  r := public.store_place_order('super-266', '{"name":"Ana","phone":"11 4444-5555","delivery":"retiro","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":1}]}');
  if (r->>'ok')::boolean then raise exception 'aceptó debajo del mínimo'; end if;
  -- Producto no marcado para la tienda: no.
  r := public.store_place_order('super-266', '{"name":"Ana","phone":"1144445555","delivery":"retiro","items":[{"product_id":"00000000-0000-0000-0000-0000000d2668","quantity":10}]}');
  if (r->>'ok')::boolean then raise exception 'aceptó un producto que no es de la tienda'; end if;
  -- Unidades con decimales: no.
  r := public.store_place_order('super-266', '{"name":"Ana","phone":"1144445555","delivery":"retiro","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":1.5}]}');
  if (r->>'ok')::boolean then raise exception 'aceptó 1,5 yerbas'; end if;
  -- Envío sin dirección: no.
  r := public.store_place_order('super-266', '{"name":"Ana","phone":"1144445555","delivery":"envio","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":2}]}');
  if (r->>'ok')::boolean then raise exception 'aceptó envío sin dirección'; end if;
  -- Campo trampa: no.
  r := public.store_place_order('super-266', '{"name":"Bot","phone":"1144445555","delivery":"retiro","website":"x","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":2}]}');
  if (r->>'ok')::boolean then raise exception 'aceptó al robot'; end if;

  -- Bien: 2 yerbas (4.400) + 1,5 kg de asado (15.000) con envío ($1.500): 20.900. El precio lo pone la base.
  r := public.store_place_order('super-266', '{"name":"Ana Pérez","phone":"11 4444-5555","delivery":"envio","address":"Rivadavia 100, Haedo","notes":"Tocar timbre","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":2,"price":1},{"product_id":"00000000-0000-0000-0000-0000000d2667","quantity":1.5}]}');
  if not (r->>'ok')::boolean then raise exception 'pedido: %', r; end if;
  if (r->>'total')::numeric <> 20900 then raise exception 'total: %', r; end if;
  -- Más de $30.000: envío gratis.
  r := public.store_place_order('super-266', '{"name":"Ana Pérez","phone":"1144445555","delivery":"envio","address":"Rivadavia 100, Haedo","items":[{"product_id":"00000000-0000-0000-0000-0000000d2667","quantity":3.5}]}');
  if (r->>'delivery_fee')::numeric <> 0 or (r->>'total')::numeric <> 35000 then raise exception 'envío gratis: %', r; end if;
  -- Tercer pedido en la hora: sí; cuarto: no.
  r := public.store_place_order('super-266', '{"name":"Ana","phone":"1144445555","delivery":"retiro","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":2}]}');
  if not (r->>'ok')::boolean then raise exception 'tercero: %', r; end if;
  r := public.store_place_order('super-266', '{"name":"Ana","phone":"1144445555","delivery":"retiro","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":2}]}');
  if (r->>'ok')::boolean then raise exception 'pasó el tope por teléfono'; end if;
end $$;

-- El cliente no lee ninguna tabla.
do $$
begin
  begin
    perform 1 from public.online_stores limit 1;
    raise exception 'anon leyó online_stores';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.customer_orders limit 1;
    raise exception 'anon leyó pedidos';
  exception when insufficient_privilege then null;
  end;
end $$;

-- La cajera ve el pedido online en Pedidos de su sucursal, con sus datos.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2669', true);
do $$
declare
  o record;
begin
  select * into o from customer_orders where source = 'online' and total = 20900;
  if o.id is null then raise exception 'la cajera no ve el pedido online'; end if;
  if o.delivery <> 'envio' or o.delivery_address <> 'Rivadavia 100, Haedo' or o.customer_phone <> '1144445555' then raise exception 'datos: %', o; end if;
  if o.notes not like 'Tienda online % · ENVÍO a Rivadavia 100, Haedo (envío $1.500) · Paga al recibir · Tocar timbre' then raise exception 'nota: %', o.notes; end if;
  if (select count(*) from customer_order_items where order_id = o.id) <> 2 then raise exception 'renglones'; end if;
  -- La cajera no configura la tienda.
  begin
    perform public.save_online_store('x-cajera', 'x', true, '00000000-0000-0000-0000-0000000d2662', true, false, 0, null, 0, null, null, null, null, true);
    raise exception 'la cajera configuró la tienda';
  exception when raise_exception then if sqlerrm = 'la cajera configuró la tienda' then raise; end if;
  end;
end $$;

-- Tienda desactivada: no se ve ni toma pedidos.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2663', true);
select public.save_online_store('super-266', 'Súper 266', false, '00000000-0000-0000-0000-0000000d2662', true, true, 1500, 30000, 3000, null, null, null, null, true);
reset role;
set local role anon;
do $$
begin
  if (public.store_public('super-266')->>'ok')::boolean then raise exception 'se ve desactivada'; end if;
  if (public.store_place_order('super-266', '{"name":"Ana","phone":"1199998888","delivery":"retiro","items":[{"product_id":"00000000-0000-0000-0000-0000000d2665","quantity":2}]}')->>'ok')::boolean then
    raise exception 'tomó un pedido desactivada';
  end if;
end $$;

reset role;
select 'ok 266_super_tienda_online';
rollback;
