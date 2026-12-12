-- Pruebas de la migración 259 (remito X con número propio por sucursal). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2591', 'Súper 259', 92591, 'full', '{sistema_supermercado}'),
  ('00000000-0000-0000-0000-0000000d2599', 'Otra 259', 92599, 'full', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d2592', '00000000-0000-0000-0000-0000000d2591', 'Centro'),
  ('00000000-0000-0000-0000-0000000d2593', '00000000-0000-0000-0000-0000000d2591', 'Norte'),
  ('00000000-0000-0000-0000-0000000d259b', '00000000-0000-0000-0000-0000000d2599', 'Otra');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2594', 'cajera@super259'),
  ('00000000-0000-0000-0000-0000000d259a', 'ajeno@otra259');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2594', '00000000-0000-0000-0000-0000000d2591', '00000000-0000-0000-0000-0000000d2592', 'Cajera', 'cashier'),
  ('00000000-0000-0000-0000-0000000d259a', '00000000-0000-0000-0000-0000000d2599', '00000000-0000-0000-0000-0000000d259b', 'Ajeno', 'owner');
insert into treasury_accounts (id, company_id, name, payment_method) values
  ('00000000-0000-0000-0000-0000000d2595', '00000000-0000-0000-0000-0000000d2591', 'Efectivo', 'cash');
insert into products (id, company_id, code, name, unit, cost, price_retail) values
  ('00000000-0000-0000-0000-0000000d2596', '00000000-0000-0000-0000-0000000d2591', '1001', 'Leche', 'unit', 900, 1500);

create temp table t259 (k text primary key, v uuid) on commit drop;
grant all on t259 to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2594', true);

do $$
declare
  v_s1 uuid;
  v_s2 uuid;
  v_norte uuid;
  v_sales uuid[] := '{}';
  v_id uuid;
  v_r jsonb;
begin
  v_s1 := (public.open_pos_shift('00000000-0000-0000-0000-0000000d2592', 0, null, null)->>'id')::uuid;
  v_s2 := (public.open_pos_shift('00000000-0000-0000-0000-0000000d2593', 0, null, null)->>'id')::uuid;
  for i in 1..3 loop
    perform public.create_pos_sale('00000000-0000-0000-0000-0000000d2592', '[{"product_id":"00000000-0000-0000-0000-0000000d2596","quantity":1}]',
      '[{"account_id":"00000000-0000-0000-0000-0000000d2595","amount":1500}]', v_s1, 0, 0, gen_random_uuid());
  end loop;
  -- La venta de Norte se toma de la respuesta: desde la 274 la cajera de Centro no ve las ventas de Norte.
  v_norte := (public.create_pos_sale('00000000-0000-0000-0000-0000000d2593', '[{"product_id":"00000000-0000-0000-0000-0000000d2596","quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000d2595","amount":1500}]', v_s2, 0, 0, gen_random_uuid())->>'sale_id')::uuid;

  -- Centro: 1, 2, 3 en orden; con cliente y CUIT con guiones.
  for v_id in select id from pos_sales where pos_shift_id = v_s1 order by created_at, id loop
    v_sales := v_sales || v_id;
  end loop;
  if (public.issue_remito_x(v_sales[1], 'Almacén Don José', '30-71234567-8')->>'number')::int <> 1 then raise exception 'el primero no es 1'; end if;
  if (public.issue_remito_x(v_sales[2])->>'number')::int <> 2 then raise exception 'el segundo no es 2'; end if;
  -- Reintento de la misma venta: el mismo número.
  v_r := public.issue_remito_x(v_sales[1], 'Otro', null);
  if (v_r->>'number')::int <> 1 or not (v_r->>'repeated')::boolean then raise exception 'el reintento cambió el número: %', v_r; end if;
  if (public.issue_remito_x(v_sales[3])->>'number')::int <> 3 then raise exception 'el tercero no es 3'; end if;
  if (select customer_doc from pos_remitos where sale_id = v_sales[1]) <> '30712345678' then raise exception 'no guardó el CUIT'; end if;

  -- Norte arranca en 1 (numeración por sucursal).
  if (public.issue_remito_x(v_norte)->>'number')::int <> 1 then raise exception 'Norte no arrancó en 1'; end if;

  -- Documento inválido: no.
  begin
    perform public.issue_remito_x(v_sales[3], null, '123');
  exception when raise_exception then null;
  end;
  insert into t259 values ('sale', v_sales[1]);
end $$;

-- Otra empresa no puede pedir un remito de esta venta.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d259a', true);
do $$
begin
  begin
    perform public.issue_remito_x((select v from t259 where k = 'sale'));
    raise exception 'otra empresa sacó un remito';
  exception when raise_exception then if sqlerrm = 'otra empresa sacó un remito' then raise; end if;
  end;
  if exists (select 1 from pos_remitos) then raise exception 'otra empresa ve los remitos'; end if;
end $$;

reset role;
select 'ok 259_super_remito_x_numero';
rollback;
