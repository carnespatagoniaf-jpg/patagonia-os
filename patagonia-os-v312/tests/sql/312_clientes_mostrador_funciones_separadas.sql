\set ON_ERROR_STOP 1
begin;

insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000311c1','Carnicería 311',99312,'full',array['clientes_cajero']);
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-0000000311b1','00000000-0000-0000-0000-0000000311c1','Local');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000311a1','cajero@311'),
 ('00000000-0000-0000-0000-0000000311a2','dueno@311');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000311a1','00000000-0000-0000-0000-0000000311c1','00000000-0000-0000-0000-0000000311b1','Cajero','cashier'),
 ('00000000-0000-0000-0000-0000000311a2','00000000-0000-0000-0000-0000000311c1','00000000-0000-0000-0000-0000000311b1','Dueño','owner');
insert into products(id,company_id,code,name,unit,cost,price_retail) values
 ('00000000-0000-0000-0000-0000000311f1','00000000-0000-0000-0000-0000000311c1','311','Asado','kg',1000,5000);
insert into customers(id,company_id,branch_id,name) values
 ('00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311c1','00000000-0000-0000-0000-0000000311b1','Cliente');
insert into treasury_accounts(id,company_id,name,payment_method) values
 ('00000000-0000-0000-0000-0000000311f2','00000000-0000-0000-0000-0000000311c1','Efectivo','cash');
insert into pos_shifts(id,company_id,branch_id,status,opened_by) values
 ('00000000-0000-0000-0000-0000000311e1','00000000-0000-0000-0000-0000000311c1','00000000-0000-0000-0000-0000000311b1','open','00000000-0000-0000-0000-0000000311a1');

create function pg_temp.must_fail(p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then return; end;
  raise exception 'Se aceptó una operación prohibida: %',p_sql;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000311a1',true);
do $$ begin
  if not public.cashier_customer_access() then raise exception 'El cajero no puede consultar Clientes'; end if;
end $$;
select public.create_butcher_charge_with_items(
 '00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311b1',public.today_ar(),
 '[{"product_id":"00000000-0000-0000-0000-0000000311f1","quantity":1}]','Desde Clientes',0,'');
-- Solo Clientes: Mostrador debe rechazar la venta a cuenta.
select pg_temp.must_fail($sql$select public.create_pos_account_sale('00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311b1','00000000-0000-0000-0000-0000000311e1','[{"product_id":"00000000-0000-0000-0000-0000000311f1","quantity":1,"unit_price":5000,"discount_amount":0}]',0,5000,'00000000-0000-0000-0000-0000000311f3')$sql$);
select pg_temp.must_fail($sql$select * from public.list_pos_account_customers('00000000-0000-0000-0000-0000000311b1')$sql$);
reset role;
-- Solo Mostrador: Clientes debe rechazar nuevas ventas, sin perder el lookup.
update companies set features=array['venta_cuenta_mostrador','no:customers.manage'] where id='00000000-0000-0000-0000-0000000311c1';
set local role authenticated;
do $$ begin
  if public.cashier_customer_access() then raise exception 'Mostrador abrió el historial de Clientes'; end if;
  if (select count(*) from public.list_pos_account_customers('00000000-0000-0000-0000-0000000311b1')) <> 1 then
    raise exception 'Mostrador no puede buscar clientes';
  end if;
  if exists (select 1 from public.customer_charges where company_id='00000000-0000-0000-0000-0000000311c1') then
    raise exception 'Mostrador puede leer movimientos históricos de Clientes';
  end if;
end $$;
select pg_temp.must_fail($sql$select public.create_butcher_charge_with_items('00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311b1',public.today_ar(),'[{"product_id":"00000000-0000-0000-0000-0000000311f1","quantity":1}]','No permitida',0,'')$sql$);
select public.create_pos_account_sale(
 '00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311b1',
 '00000000-0000-0000-0000-0000000311e1',
 '[{"product_id":"00000000-0000-0000-0000-0000000311f1","quantity":1,"unit_price":5000,"discount_amount":0}]',
 0,5000,'00000000-0000-0000-0000-0000000311f3');
reset role;
-- Las dos casillas pueden estar activas a la vez sin interferir entre sí.
update companies set features=array['clientes_cajero','venta_cuenta_mostrador'] where id='00000000-0000-0000-0000-0000000311c1';
set local role authenticated;
select public.create_butcher_charge_with_items(
 '00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311b1',public.today_ar(),
 '[{"product_id":"00000000-0000-0000-0000-0000000311f1","quantity":1}]','Desde Clientes con ambas',0,'');
select public.create_pos_account_sale(
 '00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311b1',
 '00000000-0000-0000-0000-0000000311e1',
 '[{"product_id":"00000000-0000-0000-0000-0000000311f1","quantity":1,"unit_price":5000,"discount_amount":0}]',
 0,5000,'00000000-0000-0000-0000-0000000311f4');
select pg_temp.must_fail($sql$select public.register_customer_payment('00000000-0000-0000-0000-0000000311d1','00000000-0000-0000-0000-0000000311b1',public.today_ar(),100,'00000000-0000-0000-0000-0000000311f2',null)$sql$);
select pg_temp.must_fail($sql$update public.customer_charges set reason='alterado' where company_id='00000000-0000-0000-0000-0000000311c1'$sql$);
select pg_temp.must_fail($sql$delete from public.customer_charges where company_id='00000000-0000-0000-0000-0000000311c1'$sql$);
select pg_temp.must_fail($sql$update public.customer_charge_items set line_total=1 where charge_id in (select id from public.customer_charges where company_id='00000000-0000-0000-0000-0000000311c1')$sql$);
select pg_temp.must_fail($sql$insert into public.customers(company_id,branch_id,name) values('00000000-0000-0000-0000-0000000311c1','00000000-0000-0000-0000-0000000311b1','Nuevo')$sql$);
reset role;

do $$
declare v numeric;
begin
  select count(*) into v from customer_charges where company_id='00000000-0000-0000-0000-0000000311c1';
  if v <> 4 then raise exception 'Deben quedar cuatro ventas a cuenta: %',v; end if;
  select coalesce(sum(quantity),0) into v from inventory_movements where product_id='00000000-0000-0000-0000-0000000311f1' and movement_type='venta_cuenta_corriente';
  if v <> -4 then raise exception 'Stock incorrecto: %',v; end if;
  select count(*) into v from customer_payments where company_id='00000000-0000-0000-0000-0000000311c1';
  if v <> 0 then raise exception 'El cajero registró un pago'; end if;
  select count(*) into v from treasury_movements where company_id='00000000-0000-0000-0000-0000000311c1';
  if v <> 0 then raise exception 'Se registró un movimiento de caja'; end if;
end $$;
rollback;
