\set ON_ERROR_STOP 1
begin;

insert into companies (id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000310c1','Carnicería 310',99310,'full',array['clientes_cajero','venta_cuenta_mostrador']),
 ('00000000-0000-0000-0000-0000000310c2','Otra 310',99311,'full',array['clientes_cajero']);
insert into branches (id,company_id,name) values
 ('00000000-0000-0000-0000-0000000310b1','00000000-0000-0000-0000-0000000310c1','Centro'),
 ('00000000-0000-0000-0000-0000000310b2','00000000-0000-0000-0000-0000000310c1','Norte'),
 ('00000000-0000-0000-0000-0000000310b3','00000000-0000-0000-0000-0000000310c2','Ajena');
insert into auth.users (id,email) values
 ('00000000-0000-0000-0000-0000000310a1','cajero@310'),
 ('00000000-0000-0000-0000-0000000310a2','dueno@310');
insert into profiles (id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000310a1','00000000-0000-0000-0000-0000000310c1','00000000-0000-0000-0000-0000000310b1','Cajero','cashier'),
 ('00000000-0000-0000-0000-0000000310a2','00000000-0000-0000-0000-0000000310c1','00000000-0000-0000-0000-0000000310b1','Dueño','owner');
insert into products (id,company_id,code,name,unit,cost,price_retail) values
 ('00000000-0000-0000-0000-0000000310f1','00000000-0000-0000-0000-0000000310c1','310','Asado','kg',1000,5000);
insert into customers (id,company_id,branch_id,name) values
 ('00000000-0000-0000-0000-0000000310d1','00000000-0000-0000-0000-0000000310c1','00000000-0000-0000-0000-0000000310b1','Cliente local'),
 ('00000000-0000-0000-0000-0000000310d2','00000000-0000-0000-0000-0000000310c1','00000000-0000-0000-0000-0000000310b2','Cliente norte'),
 ('00000000-0000-0000-0000-0000000310d3','00000000-0000-0000-0000-0000000310c2','00000000-0000-0000-0000-0000000310b3','Cliente ajeno');
insert into pos_shifts (id,company_id,branch_id,status,opened_by) values
 ('00000000-0000-0000-0000-0000000310e1','00000000-0000-0000-0000-0000000310c1','00000000-0000-0000-0000-0000000310b1','open','00000000-0000-0000-0000-0000000310a1'),
 ('00000000-0000-0000-0000-0000000310e2','00000000-0000-0000-0000-0000000310c1','00000000-0000-0000-0000-0000000310b2','closed','00000000-0000-0000-0000-0000000310a2'),
 ('00000000-0000-0000-0000-0000000310e3','00000000-0000-0000-0000-0000000310c1','00000000-0000-0000-0000-0000000310b1','closed','00000000-0000-0000-0000-0000000310a2');

create function pg_temp.must_fail(p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then return; end;
  raise exception 'Se aceptó una operación prohibida: %',p_sql;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000310a1',true);
select public.create_pos_account_sale(
 '00000000-0000-0000-0000-0000000310d1','00000000-0000-0000-0000-0000000310b1',
 '00000000-0000-0000-0000-0000000310e1',
 '[{"product_id":"00000000-0000-0000-0000-0000000310f1","quantity":2,"unit_price":5000,"discount_amount":500}]',
 0,9500,'00000000-0000-0000-0000-0000000310f2');
select pg_temp.must_fail($sql$select public.create_pos_account_sale('00000000-0000-0000-0000-0000000310d1','00000000-0000-0000-0000-0000000310b1','00000000-0000-0000-0000-0000000310e1','[{"description":"otra","quantity":1,"unit_price":1}]',0,1,'00000000-0000-0000-0000-0000000310f2')$sql$);
select public.create_pos_account_sale(
 '00000000-0000-0000-0000-0000000310d1','00000000-0000-0000-0000-0000000310b1',
 '00000000-0000-0000-0000-0000000310e1',
 '[{"product_id":"00000000-0000-0000-0000-0000000310f1","quantity":2,"unit_price":5000,"discount_amount":500}]',
 0,9500,'00000000-0000-0000-0000-0000000310f2');
select pg_temp.must_fail($sql$select public.create_pos_account_sale('00000000-0000-0000-0000-0000000310d2','00000000-0000-0000-0000-0000000310b1','00000000-0000-0000-0000-0000000310e1','[{"description":"x","quantity":1,"unit_price":100}]',0,100,'00000000-0000-0000-0000-0000000310f3')$sql$);
select pg_temp.must_fail($sql$select public.create_pos_account_sale('00000000-0000-0000-0000-0000000310d3','00000000-0000-0000-0000-0000000310b1','00000000-0000-0000-0000-0000000310e1','[{"description":"x","quantity":1,"unit_price":100}]',0,100,'00000000-0000-0000-0000-0000000310f4')$sql$);
select pg_temp.must_fail($sql$select public.create_pos_account_sale('00000000-0000-0000-0000-0000000310d2','00000000-0000-0000-0000-0000000310b2','00000000-0000-0000-0000-0000000310e2','[{"description":"x","quantity":1,"unit_price":100}]',0,100,'00000000-0000-0000-0000-0000000310f5')$sql$);
select pg_temp.must_fail($sql$select public.create_pos_account_sale('00000000-0000-0000-0000-0000000310d1','00000000-0000-0000-0000-0000000310b1','00000000-0000-0000-0000-0000000310e3','[{"description":"x","quantity":1,"unit_price":100}]',0,100,'00000000-0000-0000-0000-0000000310f6')$sql$);
select pg_temp.must_fail($sql$update public.customer_charges set amount=1 where idempotency_key='00000000-0000-0000-0000-0000000310f2'$sql$);
select pg_temp.must_fail($sql$delete from public.customer_charges where idempotency_key='00000000-0000-0000-0000-0000000310f2'$sql$);
select pg_temp.must_fail($sql$update public.customer_charge_items set line_total=1 where charge_id=(select id from public.customer_charges where idempotency_key='00000000-0000-0000-0000-0000000310f2')$sql$);
reset role;
update companies set features='{}' where id='00000000-0000-0000-0000-0000000310c1';
set local role authenticated;
select pg_temp.must_fail($sql$select public.create_pos_account_sale('00000000-0000-0000-0000-0000000310d1','00000000-0000-0000-0000-0000000310b1','00000000-0000-0000-0000-0000000310e1','[{"description":"x","quantity":1,"unit_price":100}]',0,100,'00000000-0000-0000-0000-0000000310f7')$sql$);
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000310a2',true);

do $$
declare v numeric;
begin
  select coalesce(sum(amount),0) into v from customer_charges where idempotency_key='00000000-0000-0000-0000-0000000310f2';
  if v <> 9500 then raise exception 'Cargo duplicado o importe incorrecto: %',v; end if;
  select balance into v from customer_balance where customer_id='00000000-0000-0000-0000-0000000310d1';
  if v <> 9500 then raise exception 'Saldo incorrecto: %',v; end if;
  select coalesce(sum(quantity),0) into v from inventory_movements where reference_type='customer_charge' and product_id='00000000-0000-0000-0000-0000000310f1';
  if v <> -2 then raise exception 'Stock descontado más de una vez: %',v; end if;
  select count(*) into v from customer_charge_items where charge_id=(select id from customer_charges where idempotency_key='00000000-0000-0000-0000-0000000310f2');
  if v <> 1 then raise exception 'Detalle duplicado: %',v; end if;
  select count(*) into v from pos_sales where company_id='00000000-0000-0000-0000-0000000310c1';
  if v <> 0 then raise exception 'Se creó una venta cobrada'; end if;
  select count(*) into v from treasury_movements where company_id='00000000-0000-0000-0000-0000000310c1';
  if v <> 0 then raise exception 'Se registró un cobro'; end if;
  select count(*) into v from customer_payments where company_id='00000000-0000-0000-0000-0000000310c1';
  if v <> 0 then raise exception 'Se creó un pago de cuenta corriente'; end if;
  select (public.pos_shift_expected('00000000-0000-0000-0000-0000000310e1')->>'cash_expected')::numeric into v;
  if v <> 0 then raise exception 'La venta a cuenta aumentó el efectivo esperado: %',v; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000310a2',true);
select public.create_butcher_charge_with_items(
 '00000000-0000-0000-0000-0000000310d1','00000000-0000-0000-0000-0000000310b1',current_date,
 '[{"product_id":"00000000-0000-0000-0000-0000000310f1","quantity":1}]','Dueño',0,'');
reset role;
rollback;
