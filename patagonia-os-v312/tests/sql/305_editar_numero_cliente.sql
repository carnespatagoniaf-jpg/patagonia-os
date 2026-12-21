\set ON_ERROR_STOP 1
begin;
insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-00000305c001','Carnicería 305',99305,'empresa','{clientes_cajero}'),
 ('00000000-0000-0000-0000-00000305c002','Súper 305',99306,'full','{sistema_supermercado}');
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-00000305b001','00000000-0000-0000-0000-00000305c001','Centro'),
 ('00000000-0000-0000-0000-00000305b002','00000000-0000-0000-0000-00000305c002','Súper');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000305a001','owner@305.test'),
 ('00000000-0000-0000-0000-00000305a002','cashier@305.test'),
 ('00000000-0000-0000-0000-00000305a003','super@305.test');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-00000305a001','00000000-0000-0000-0000-00000305c001','00000000-0000-0000-0000-00000305b001','Dueño','owner'),
 ('00000000-0000-0000-0000-00000305a002','00000000-0000-0000-0000-00000305c001','00000000-0000-0000-0000-00000305b001','Cajero','cashier'),
 ('00000000-0000-0000-0000-00000305a003','00000000-0000-0000-0000-00000305c002','00000000-0000-0000-0000-00000305b002','Súper','owner');
insert into customers(id,company_id,branch_id,name) values
 ('00000000-0000-0000-0000-00000305d001','00000000-0000-0000-0000-00000305c001','00000000-0000-0000-0000-00000305b001','Ana'),
 ('00000000-0000-0000-0000-00000305d002','00000000-0000-0000-0000-00000305c001','00000000-0000-0000-0000-00000305b001','Beto'),
 ('00000000-0000-0000-0000-00000305d003','00000000-0000-0000-0000-00000305c002','00000000-0000-0000-0000-00000305b002','Súper');
create function pg_temp.must_fail(q text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then return; end;
  raise exception 'Se permitió una operación inválida: %',q;
end $$;
grant execute on function pg_temp.must_fail(text) to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000305a001',true);
select set_config('request.jwt.claim.role','authenticated',true);
select public.update_butcher_customer('00000000-0000-0000-0000-00000305d001','Ana corregida',null,null,null,true,null,null,'Calle 1',10);
select pg_temp.must_fail($q$select public.update_butcher_customer('00000000-0000-0000-0000-00000305d001','Ana',null,null,null,true,null,null,'Calle 1',2)$q$);
select pg_temp.must_fail($q$select public.update_butcher_customer('00000000-0000-0000-0000-00000305d001','Ana',null,null,null,true,null,null,'Calle 1',0)$q$);
select public.update_butcher_customer('00000000-0000-0000-0000-00000305d001','Ana final',p_address=>'Calle 2');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000305a002',true);
select pg_temp.must_fail($q$select public.update_butcher_customer('00000000-0000-0000-0000-00000305d001','Ana',null,null,null,true,null,null,'Calle 1',11)$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000305a003',true);
select pg_temp.must_fail($q$update public.customers set number=12 where id='00000000-0000-0000-0000-00000305d003'$q$);
reset role;
do $$
begin
  if not exists (select 1 from customers where id='00000000-0000-0000-0000-00000305d001' and number=10 and name='Ana final' and address='Calle 2') then
    raise exception 'La ficha no conservó el número corregido';
  end if;
  if not exists (select 1 from audit_log where entity_id='00000000-0000-0000-0000-00000305d001' and action='customer.number_update'
      and new_data->>'number_to'='10') then raise exception 'Falta auditoría del número'; end if;
  if (select number from customers where id='00000000-0000-0000-0000-00000305d003') <> 1 then
    raise exception 'Otro sistema cambió el número';
  end if;
end $$;
rollback;
