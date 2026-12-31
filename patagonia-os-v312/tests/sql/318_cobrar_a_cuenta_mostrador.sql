\set ON_ERROR_STOP 1
begin;

insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000318c1','Carnicería 318',99318,'full','{}');
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-0000000318b1','00000000-0000-0000-0000-0000000318c1','Local'),
 ('00000000-0000-0000-0000-0000000318b2','00000000-0000-0000-0000-0000000318c1','Otro local');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000318a1','cajero@318'),
 ('00000000-0000-0000-0000-0000000318a2','dueno@318');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000318a1','00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318b1','Cajero','cashier'),
 ('00000000-0000-0000-0000-0000000318a2','00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318b1','Dueño','owner');
insert into customers(id,company_id,branch_id,name) values
 ('00000000-0000-0000-0000-0000000318d1','00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318b1','Cliente local'),
 ('00000000-0000-0000-0000-0000000318d2','00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318b2','Cliente ajeno'),
 ('00000000-0000-0000-0000-0000000318d3','00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318b1','Cliente sin deuda');
insert into customer_charges(company_id,customer_id,charge_date,amount,reason) values
 ('00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318d1',public.today_ar(),3000,'Venta anterior'),
 ('00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318d2',public.today_ar(),1000,'Venta otro local');
insert into treasury_accounts(id,company_id,name,payment_method) values
 ('00000000-0000-0000-0000-0000000318f1','00000000-0000-0000-0000-0000000318c1','Efectivo','cash'),
 ('00000000-0000-0000-0000-0000000318f2','00000000-0000-0000-0000-0000000318c1','Transferencia','transfer');
insert into pos_shifts(id,company_id,branch_id,status,opened_by) values
 ('00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318c1','00000000-0000-0000-0000-0000000318b1','open','00000000-0000-0000-0000-0000000318a1');

create function pg_temp.must_fail(p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then return; end;
  raise exception 'Se aceptó una operación prohibida: %',p_sql;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000318a1',true);
select pg_temp.must_fail($sql$select * from public.list_pos_collection_customers('00000000-0000-0000-0000-0000000318b1')$sql$);
select pg_temp.must_fail($sql$select public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f3','00000000-0000-0000-0000-0000000318d1','00000000-0000-0000-0000-0000000318b1','00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f1',1000,null)$sql$);
reset role;

update companies set features=array['cobro_cuenta_mostrador'] where id='00000000-0000-0000-0000-0000000318c1';
set local role authenticated;
do $$ begin
  if public.cashier_customer_access() then raise exception 'La pestaña abrió Clientes'; end if;
  if (select count(*) from public.list_pos_collection_customers('00000000-0000-0000-0000-0000000318b1'))<>2 then
    raise exception 'La búsqueda no respeta la sucursal'; end if;
  if (select balance from public.list_pos_collection_customers('00000000-0000-0000-0000-0000000318b1')
      where id='00000000-0000-0000-0000-0000000318d1')<>3000 or
     (select balance from public.list_pos_collection_customers('00000000-0000-0000-0000-0000000318b1')
      where id='00000000-0000-0000-0000-0000000318d3')<>0 then
    raise exception 'Saldo incorrecto'; end if;
  if exists(select 1 from public.customer_payments where company_id='00000000-0000-0000-0000-0000000318c1') then
    raise exception 'El cajero puede leer los pagos históricos'; end if;
end $$;
select pg_temp.must_fail($sql$select public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f4','00000000-0000-0000-0000-0000000318d2','00000000-0000-0000-0000-0000000318b1','00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f1',100,null)$sql$);
select public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f3',
 '00000000-0000-0000-0000-0000000318d1','00000000-0000-0000-0000-0000000318b1',
 '00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f1',1000,null);
do $$ declare r jsonb; begin
  r := public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f3',
   '00000000-0000-0000-0000-0000000318d1','00000000-0000-0000-0000-0000000318b1',
   '00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f1',1000,null);
  if not (r->>'repeated')::boolean or (r->>'balance')::numeric<>2000 then
    raise exception 'El reintento duplicó el cobro'; end if;
end $$;
select public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f5',
 '00000000-0000-0000-0000-0000000318d1','00000000-0000-0000-0000-0000000318b1',
 '00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f2',500,null);
do $$ declare r jsonb; begin
  r := public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f6',
   '00000000-0000-0000-0000-0000000318d1','00000000-0000-0000-0000-0000000318b1',
   '00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f1',1600,null);
  if (r->>'balance')::numeric<>-100 then raise exception 'El excedente no dejó saldo a favor: %',r; end if;
  r := public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f8',
   '00000000-0000-0000-0000-0000000318d3','00000000-0000-0000-0000-0000000318b1',
   '00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f1',200,null);
  if (r->>'balance')::numeric<>-200 then raise exception 'El cliente sin deuda no quedó a favor: %',r; end if;
  if (select balance from public.list_pos_collection_customers('00000000-0000-0000-0000-0000000318b1')
      where id='00000000-0000-0000-0000-0000000318d1')<>-100 then
    raise exception 'El cliente con saldo a favor desapareció de la búsqueda'; end if;
end $$;
select pg_temp.must_fail($sql$select public.update_customer_payment((select id from public.list_pos_customer_collections('00000000-0000-0000-0000-0000000318e1') limit 1),public.today_ar(),1,'00000000-0000-0000-0000-0000000318f1',null)$sql$);
do $$ begin
  if (select count(*) from public.list_pos_customer_collections('00000000-0000-0000-0000-0000000318e1'))<>4 then
    raise exception 'El turno no muestra los cuatro cobros'; end if;
end $$;
reset role;

do $$ declare v_cash numeric; v_payments numeric; v_sales integer; begin
  select coalesce(sum(amount),0) into v_cash from treasury_movements
    where pos_shift_id='00000000-0000-0000-0000-0000000318e1' and account_id='00000000-0000-0000-0000-0000000318f1';
  select coalesce(sum(amount),0) into v_payments from customer_payments
    where company_id='00000000-0000-0000-0000-0000000318c1';
  select count(*) into v_sales from pos_sales where company_id='00000000-0000-0000-0000-0000000318c1';
  if v_cash<>2800 or v_payments<>3300 or v_sales<>0 then
    raise exception 'Cobro, Tesorería o ventas incorrectos: %, %, %',v_cash,v_payments,v_sales; end if;
end $$;
set local role authenticated;
do $$ declare r jsonb; begin
  r := public.close_pos_shift('00000000-0000-0000-0000-0000000318e1',2800);
  if (r->>'expected_cash')::numeric<>2800 or (r->>'difference')::numeric<>0
     or (r->>'total')::numeric<>0 then
    raise exception 'El arqueo o las ventas contaron mal el cobro: %',r; end if;
end $$;
select pg_temp.must_fail($sql$select public.register_pos_customer_collection('00000000-0000-0000-0000-0000000318f7','00000000-0000-0000-0000-0000000318d1','00000000-0000-0000-0000-0000000318b1','00000000-0000-0000-0000-0000000318e1','00000000-0000-0000-0000-0000000318f1',100,null)$sql$);
reset role;
update profiles set denied_permissions=array['pos.collect_customer'] where id='00000000-0000-0000-0000-0000000318a1';
set local role authenticated;
select pg_temp.must_fail($sql$select * from public.list_pos_collection_customers('00000000-0000-0000-0000-0000000318b1')$sql$);
reset role;
rollback;
