\set ON_ERROR_STOP 1
begin;
insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-00000315c001','Costo de prueba',99315,'empresa','{}'),
 ('00000000-0000-0000-0000-00000315c002','Otra empresa',99316,'empresa','{}');
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-00000315b001','00000000-0000-0000-0000-00000315c001','Centro'),
 ('00000000-0000-0000-0000-00000315b002','00000000-0000-0000-0000-00000315c001','Norte'),
 ('00000000-0000-0000-0000-00000315b003','00000000-0000-0000-0000-00000315c002','Otra');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000315a001','owner@315.test'),
 ('00000000-0000-0000-0000-00000315a002','cashier@315.test'),
 ('00000000-0000-0000-0000-00000315a003','readonly@315.test'),
 ('00000000-0000-0000-0000-00000315a004','other@315.test');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-00000315a001','00000000-0000-0000-0000-00000315c001','00000000-0000-0000-0000-00000315b001','Dueño','owner'),
 ('00000000-0000-0000-0000-00000315a002','00000000-0000-0000-0000-00000315c001','00000000-0000-0000-0000-00000315b001','Cajero','cashier'),
 ('00000000-0000-0000-0000-00000315a003','00000000-0000-0000-0000-00000315c001','00000000-0000-0000-0000-00000315b001','Lectura','readonly'),
 ('00000000-0000-0000-0000-00000315a004','00000000-0000-0000-0000-00000315c002','00000000-0000-0000-0000-00000315b003','Otra','owner');
insert into products(id,company_id,code,name,unit,cost,price_retail,branch_id) values
 ('00000000-0000-0000-0000-00000315d001','00000000-0000-0000-0000-00000315c001','315','Asado','kg',100,200,null),
 ('00000000-0000-0000-0000-00000315d002','00000000-0000-0000-0000-00000315c001','316','Otro local','kg',100,200,'00000000-0000-0000-0000-00000315b002');
create function pg_temp.must_fail(q text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then return; end;
  raise exception 'Se permitió una operación inválida: %', q;
end $$;
grant execute on function pg_temp.must_fail(text) to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000315a001',true);
select set_config('request.jwt.claim.role','authenticated',true);
select public.update_product_cost('00000000-0000-0000-0000-00000315b001','00000000-0000-0000-0000-00000315d001',125.50);
reset role;
do $$
begin
  if not exists (select 1 from public.products where id='00000000-0000-0000-0000-00000315d001'
      and cost=125.50 and price_retail=200 and name='Asado') then
    raise exception 'El costo cambió otros datos o no se guardó';
  end if;
  if not exists (select 1 from public.product_cost_history where product_id='00000000-0000-0000-0000-00000315d001'
      and old_cost=100 and new_cost=125.50) then
    raise exception 'Falta el historial de costo';
  end if;
  if not exists (select 1 from public.audit_log where action='product.cost_update'
      and entity_id='00000000-0000-0000-0000-00000315d001') then
    raise exception 'Falta la auditoría';
  end if;
end $$;
set local role authenticated;
select pg_temp.must_fail($q$select public.update_product_cost('00000000-0000-0000-0000-00000315b001','00000000-0000-0000-0000-00000315d001',-1)$q$);
select pg_temp.must_fail($q$select public.update_product_cost('00000000-0000-0000-0000-00000315b001','00000000-0000-0000-0000-00000315d002',100)$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000315a002',true);
select pg_temp.must_fail($q$select public.update_product_cost('00000000-0000-0000-0000-00000315b001','00000000-0000-0000-0000-00000315d001',100)$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000315a003',true);
select pg_temp.must_fail($q$select public.update_product_cost('00000000-0000-0000-0000-00000315b001','00000000-0000-0000-0000-00000315d001',100)$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000315a004',true);
select pg_temp.must_fail($q$select public.update_product_cost('00000000-0000-0000-0000-00000315b003','00000000-0000-0000-0000-00000315d001',100)$q$);
rollback;
