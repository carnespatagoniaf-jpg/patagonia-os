\set ON_ERROR_STOP 1
begin;
insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-00000304c001','Carnicería de prueba',99304,'empresa','{}'),
 ('00000000-0000-0000-0000-00000304c002','Otro sistema',99305,'full','{sistema_supermercado}');
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-00000304b001','00000000-0000-0000-0000-00000304c001','Centro'),
 ('00000000-0000-0000-0000-00000304b002','00000000-0000-0000-0000-00000304c002','Súper');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000304a001','owner@304.test'),
 ('00000000-0000-0000-0000-00000304a002','cashier@304.test'),
 ('00000000-0000-0000-0000-00000304a003','super@304.test');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-00000304a001','00000000-0000-0000-0000-00000304c001','00000000-0000-0000-0000-00000304b001','Dueño','owner'),
 ('00000000-0000-0000-0000-00000304a002','00000000-0000-0000-0000-00000304c001','00000000-0000-0000-0000-00000304b001','Cajero','cashier'),
 ('00000000-0000-0000-0000-00000304a003','00000000-0000-0000-0000-00000304c002','00000000-0000-0000-0000-00000304b002','Súper','owner');
insert into products(id,company_id,code,name,unit,cost,price_retail,branch_id) values
 ('00000000-0000-0000-0000-00000304d001','00000000-0000-0000-0000-00000304c001','304','Asado','kg',100,200,null);
create function pg_temp.must_fail(q text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then return; end;
  raise exception 'Se permitió una operación inválida: %',q;
end $$;
grant execute on function pg_temp.must_fail(text) to authenticated;
create temp table pg_temp.resultados(cliente uuid, primero uuid, corregido uuid, vacio uuid, largo uuid, anterior uuid);
grant all on pg_temp.resultados to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000304a001',true);
select set_config('request.jwt.claim.role','authenticated',true);
do $$
declare c uuid; r jsonb; lines jsonb := '[{"product_id":"00000000-0000-0000-0000-00000304d001","quantity":1}]';
begin
  c := (public.create_butcher_customer('00000000-0000-0000-0000-00000304b001','Ana',p_address=>'Calle 1')->>'id')::uuid;
  r := public.create_butcher_charge_with_items(c,'00000000-0000-0000-0000-00000304b001',current_date,lines);
  if r->>'delivery_address' is distinct from 'Calle 1' then raise exception 'No tomó la ficha'; end if;
  insert into pg_temp.resultados(cliente,primero) values (c,(r->>'id')::uuid);
  perform public.update_butcher_customer(c,'Ana',p_address=>'Calle nueva');
  r := public.create_butcher_charge_with_items(c,'00000000-0000-0000-0000-00000304b001',current_date,lines,p_delivery_address=>'  Puerta 2  ');
  update pg_temp.resultados set corregido=(r->>'id')::uuid;
  r := public.create_butcher_charge_with_items(c,'00000000-0000-0000-0000-00000304b001',current_date,lines,p_delivery_address=>'');
  update pg_temp.resultados set vacio=(r->>'id')::uuid;
  r := public.create_butcher_charge_with_items(c,'00000000-0000-0000-0000-00000304b001',current_date,lines,p_delivery_address=>repeat('Dirección larga ',60));
  update pg_temp.resultados set largo=(r->>'id')::uuid;
  r := public.create_customer_charge_with_items(c,'00000000-0000-0000-0000-00000304b001',current_date,lines);
  update pg_temp.resultados set anterior=(r->>'id')::uuid;
  perform pg_temp.must_fail(format('select public.create_butcher_charge_with_items(%L,%L,current_date,%L,p_delivery_address=>%L)',c,'00000000-0000-0000-0000-00000304b001',lines,repeat('x',1001)));
end $$;
reset role;
do $$
declare r pg_temp.resultados%rowtype;
begin
  select * into r from pg_temp.resultados;
  if (select address from public.customers where id=r.cliente) is distinct from 'Calle nueva' then raise exception 'Ficha incorrecta'; end if;
  if (select delivery_address from public.customer_charges where id=r.primero) is distinct from 'Calle 1' then raise exception 'La reimpresión cambió'; end if;
  if (select delivery_address from public.customer_charges where id=r.corregido) is distinct from 'Puerta 2' then raise exception 'Corrección incorrecta'; end if;
  if (select delivery_address from public.customer_charges where id=r.vacio) is not null then raise exception 'No respetó dirección vacía'; end if;
  if (select delivery_address from public.customer_charges where id=r.largo) is distinct from btrim(repeat('Dirección larga ',60)) then raise exception 'Dirección larga truncada'; end if;
  if (select delivery_address from public.customer_charges where id=r.anterior) is not null then raise exception 'Cambió el flujo anterior'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000304a002',true);
select pg_temp.must_fail($q$select public.create_butcher_customer('00000000-0000-0000-0000-00000304b001','Sin permiso')$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000304a003',true);
select pg_temp.must_fail($q$select public.create_butcher_customer('00000000-0000-0000-0000-00000304b002','Otro sistema')$q$);
rollback;
