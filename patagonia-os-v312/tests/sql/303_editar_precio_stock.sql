\set ON_ERROR_STOP 1
begin;
insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-00000302c001','Carnicería de prueba',99302,'empresa','{}'),
 ('00000000-0000-0000-0000-00000302c003','Otro sistema',99304,'full','{sistema_supermercado}');
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302c001','Centro'),
 ('00000000-0000-0000-0000-00000302b002','00000000-0000-0000-0000-00000302c001','Norte'),
 ('00000000-0000-0000-0000-00000302b004','00000000-0000-0000-0000-00000302c003','Súper');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000302a001','owner@302.test'),
 ('00000000-0000-0000-0000-00000302a003','cashier@302.test'),
 ('00000000-0000-0000-0000-00000302a006','super@302.test');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-00000302a001','00000000-0000-0000-0000-00000302c001','00000000-0000-0000-0000-00000302b001','Dueño','owner'),
 ('00000000-0000-0000-0000-00000302a003','00000000-0000-0000-0000-00000302c001','00000000-0000-0000-0000-00000302b001','Cajero','cashier'),
 ('00000000-0000-0000-0000-00000302a006','00000000-0000-0000-0000-00000302c003','00000000-0000-0000-0000-00000302b004','Súper','owner');
insert into products(id,company_id,code,name,unit,cost,price_retail,branch_id) values
 ('00000000-0000-0000-0000-00000302d001','00000000-0000-0000-0000-00000302c001','302','Asado','kg',100,200,null),
 ('00000000-0000-0000-0000-00000302d002','00000000-0000-0000-0000-00000302c001','303','Otro local','kg',100,200,'00000000-0000-0000-0000-00000302b002');
create function pg_temp.must_fail(q text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then return; end;
  raise exception 'Se permitió una operación inválida: %',q;
end $$;
grant execute on function pg_temp.must_fail(text) to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a001',true);
select set_config('request.jwt.claim.role','authenticated',true);
select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',300.50);
reset role;
do $$
begin
  if not exists (select 1 from public.products where id='00000000-0000-0000-0000-00000302d001' and price_retail=300.50 and cost=100) then
    raise exception 'Precio o costo incorrectos';
  end if;
  if not exists (select 1 from public.audit_log where action='product.bulk_price_update' and new_data->>'count'='1') then
    raise exception 'Sin auditoría';
  end if;
end $$;
set local role authenticated;
select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',0);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',-1)$q$);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d002',100)$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a003',true);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',100)$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a006',true);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b004','00000000-0000-0000-0000-00000302d001',100)$q$);
rollback;
