-- Pruebas de la migración 265 (cupones). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2651', 'Súper 265', 92651, 'full', '{sistema_supermercado}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2652', '00000000-0000-0000-0000-0000000d2651', 'Centro');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2653', 'duenio@super265'),
  ('00000000-0000-0000-0000-0000000d2659', 'cajera@super265');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2653', '00000000-0000-0000-0000-0000000d2651', '00000000-0000-0000-0000-0000000d2652', 'Dueño', 'owner'),
  ('00000000-0000-0000-0000-0000000d2659', '00000000-0000-0000-0000-0000000d2651', '00000000-0000-0000-0000-0000000d2652', 'Cajera', 'cashier');
-- Dos ventas ya cobradas (total = lo que pagó, con el descuento del cupón incluido en discount_amount).
insert into pos_sales (id, company_id, branch_id, total, discount_amount, created_by) values
  ('00000000-0000-0000-0000-0000000d2661', '00000000-0000-0000-0000-0000000d2651', '00000000-0000-0000-0000-0000000d2652', 9000, 1000, '00000000-0000-0000-0000-0000000d2659'),
  ('00000000-0000-0000-0000-0000000d2662', '00000000-0000-0000-0000-0000000d2651', '00000000-0000-0000-0000-0000000d2652', 4500, 500, '00000000-0000-0000-0000-0000000d2659');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2653', true);

create temp table _t (k text primary key, v uuid) on commit drop;
create temp table _codes (n integer, code text) on commit drop;
grant all on _t, _codes to authenticated;

do $$
declare
  v_general uuid;
  v_unico uuid;
begin
  -- 10 % con tope de $1.500 desde $5.000, código general con 2 usos.
  v_general := public.create_coupon_campaign('Verano', 'pct', 10, 1500, 5000, null, public.today_ar() + 30, false, 'verano10', null, 2);
  -- $500 de un solo uso, 3 códigos.
  v_unico := public.create_coupon_campaign('Vuelta', 'monto', 500, null, 0, null, null, true, null, 3, null);
  insert into _t values ('general', v_general), ('unico', v_unico);
  insert into _codes select row_number() over (order by code), code from coupons where campaign_id = v_unico;
  if (select count(*) from coupons where campaign_id = v_unico) <> 3 then raise exception 'no generó 3 códigos'; end if;
  if (select code from coupons where campaign_id = v_general) <> 'VERANO10' then raise exception 'el código general no quedó en mayúsculas'; end if;
  begin
    perform public.create_coupon_campaign('Otra', 'pct', 5, null, 0, null, null, false, 'VERANO10', null, null);
    raise exception 'repitió el código';
  exception when raise_exception then if sqlerrm = 'repitió el código' then raise; end if;
  end;
  begin
    perform public.create_coupon_campaign('Mal', 'pct', 150, null, 0, null, null, false, 'MAL150', null, null);
    raise exception 'aceptó 150 %%';
  exception when raise_exception then if sqlerrm like 'aceptó 150%' then raise; end if;
  end;
end $$;

-- La cajera usa los cupones.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2659', true);
do $$
declare
  r jsonb;
  r2 jsonb;
  v_code text;
begin
  -- No llega a la compra mínima.
  r := public.reserve_coupon('verano10', 4000, '00000000-0000-0000-0000-0000000d2652');
  if (r->>'ok')::boolean then raise exception 'aceptó debajo del mínimo'; end if;
  -- 10 % de 10.000 = 1.000 (tope 1.500). Se confirma con la venta 1.
  r := public.reserve_coupon('VERANO10', 10000, '00000000-0000-0000-0000-0000000d2652');
  if not (r->>'ok')::boolean or (r->>'discount')::numeric <> 1000 then raise exception 'reserva 1: %', r; end if;
  -- Más descuento del que corresponde: no.
  begin
    perform public.confirm_coupon_use((r->>'use_id')::uuid, '00000000-0000-0000-0000-0000000d2661', 5000);
    raise exception 'confirmó de más';
  exception when raise_exception then if sqlerrm = 'confirmó de más' then raise; end if;
  end;
  perform public.confirm_coupon_use((r->>'use_id')::uuid, '00000000-0000-0000-0000-0000000d2661', 1000);
  -- Tope de $1.500 sobre una compra de $50.000.
  r := public.reserve_coupon('VERANO10', 50000, '00000000-0000-0000-0000-0000000d2652');
  if (r->>'discount')::numeric <> 1500 then raise exception 'no topeó: %', r; end if;
  -- Ya van 2 (1 usado + 1 reservado): el tercero no.
  r2 := public.reserve_coupon('VERANO10', 10000, '00000000-0000-0000-0000-0000000d2652');
  if (r2->>'ok')::boolean then raise exception 'pasó el tope de usos'; end if;
  -- Se libera la reserva: vuelve a haber lugar.
  perform public.release_coupon_use((r->>'use_id')::uuid);
  r2 := public.reserve_coupon('VERANO10', 10000, '00000000-0000-0000-0000-0000000d2652');
  if not (r2->>'ok')::boolean then raise exception 'no liberó: %', r2; end if;

  -- Un solo uso: reservado en una caja, en otra no se puede; confirmado con la venta 2, tampoco.
  select code into v_code from _codes where n = 1;
  r := public.reserve_coupon(v_code, 5000, '00000000-0000-0000-0000-0000000d2652');
  if not (r->>'ok')::boolean or (r->>'discount')::numeric <> 500 then raise exception 'único: %', r; end if;
  r2 := public.reserve_coupon(v_code, 5000, '00000000-0000-0000-0000-0000000d2652');
  if (r2->>'ok')::boolean then raise exception 'dos cajas usaron el mismo código'; end if;
  perform public.confirm_coupon_use((r->>'use_id')::uuid, '00000000-0000-0000-0000-0000000d2662', 500);
  -- Monto fijo más grande que la compra: descuenta lo que sale.
  select code into v_code from _codes where n = 2;
  r := public.reserve_coupon(v_code, 300, '00000000-0000-0000-0000-0000000d2652');
  if (r->>'discount')::numeric <> 300 then raise exception 'monto mayor que la compra: %', r; end if;
  -- Código que no existe.
  if (public.reserve_coupon('NOEXISTE', 5000, '00000000-0000-0000-0000-0000000d2652')->>'ok')::boolean then raise exception 'aceptó cualquier código'; end if;
  -- La cajera no ve los códigos ni crea campañas.
  if (select count(*) from coupons) <> 0 then raise exception 'la cajera ve los códigos'; end if;
  begin
    perform public.create_coupon_campaign('x', 'monto', 1, null, 0, null, null, false, 'CAJERA1', null, null);
    raise exception 'la cajera creó una campaña';
  exception when raise_exception then if sqlerrm = 'la cajera creó una campaña' then raise; end if;
  end;
end $$;

-- Reporte del dueño; una campaña dada de baja no se puede usar.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2653', true);
do $$
declare
  r record;
begin
  select * into r from public.coupon_campaigns_report() where name = 'Verano';
  if r.used <> 1 or r.discount_total <> 1000 or r.sales_total <> 9000 then raise exception 'reporte: % % %', r.used, r.discount_total, r.sales_total; end if;
  perform public.set_coupon_campaign_active((select v from _t where k = 'general'), false);
  if (public.reserve_coupon('VERANO10', 10000, '00000000-0000-0000-0000-0000000d2652')->>'ok')::boolean then raise exception 'usó una campaña dada de baja'; end if;
end $$;

reset role;
select 'ok 265_super_cupones';
rollback;
