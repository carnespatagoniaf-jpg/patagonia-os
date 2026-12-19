\set ON_ERROR_STOP 1
begin;
insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-00000302c001','Carnicería de prueba',99302,'empresa','{freezer,clientes_cajero}'),
 ('00000000-0000-0000-0000-00000302c002','Sin freezer',99303,'full','{}'),
 ('00000000-0000-0000-0000-00000302c003','Otro sistema',99304,'full','{sistema_supermercado,freezer}');
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302c001','Centro'),
 ('00000000-0000-0000-0000-00000302b002','00000000-0000-0000-0000-00000302c001','Norte'),
 ('00000000-0000-0000-0000-00000302b003','00000000-0000-0000-0000-00000302c002','Otra'),
 ('00000000-0000-0000-0000-00000302b004','00000000-0000-0000-0000-00000302c003','Súper');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000302a001','owner@302.test'),
 ('00000000-0000-0000-0000-00000302a002','manager@302.test'),
 ('00000000-0000-0000-0000-00000302a003','cashier@302.test'),
 ('00000000-0000-0000-0000-00000302a004','readonly@302.test'),
 ('00000000-0000-0000-0000-00000302a005','other@302.test'),
 ('00000000-0000-0000-0000-00000302a006','super@302.test');
insert into profiles(id,company_id,branch_id,full_name,role)
 select id,'00000000-0000-0000-0000-00000302c001','00000000-0000-0000-0000-00000302b001',email,
 case right(id::text,1) when '1' then 'owner' when '2' then 'manager' when '3' then 'cashier' else 'readonly' end
 from auth.users where id in ('00000000-0000-0000-0000-00000302a001','00000000-0000-0000-0000-00000302a002','00000000-0000-0000-0000-00000302a003','00000000-0000-0000-0000-00000302a004');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-00000302a005','00000000-0000-0000-0000-00000302c002','00000000-0000-0000-0000-00000302b003','Otro','owner'),
 ('00000000-0000-0000-0000-00000302a006','00000000-0000-0000-0000-00000302c003','00000000-0000-0000-0000-00000302b004','Súper','owner');
insert into products(id,company_id,code,name,unit,cost,price_retail,branch_id) values
 ('00000000-0000-0000-0000-00000302d001','00000000-0000-0000-0000-00000302c001','302','Asado','kg',100,200,null),
 ('00000000-0000-0000-0000-00000302d002','00000000-0000-0000-0000-00000302c001','303','Otro local','kg',100,200,'00000000-0000-0000-0000-00000302b002');
insert into treasury_accounts(id,company_id,name,payment_method) values
 ('00000000-0000-0000-0000-00000302e001','00000000-0000-0000-0000-00000302c001','Efectivo','cash');

create function pg_temp.must_fail(q text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then return; end;
  raise exception 'Se permitió una operación inválida: %',q;
end $$;
grant execute on function pg_temp.must_fail(text) to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a001',true);
select set_config('request.jwt.claim.role','authenticated',true);

-- Persistencia: dirección opcional, ficha, corrección por comprobante, larga y remitos anteriores.
do $$
declare customer uuid; charge uuid; r jsonb; a text; lines jsonb := '[{"product_id":"00000000-0000-0000-0000-00000302d001","quantity":1}]';
begin
  customer := (public.create_butcher_customer('00000000-0000-0000-0000-00000302b001','Ana',p_address=>'Calle 1')->>'id')::uuid;
  r := public.create_butcher_charge_with_items(customer,'00000000-0000-0000-0000-00000302b001',current_date,lines);
  charge := (r->>'id')::uuid;
  if r->>'delivery_address' is distinct from 'Calle 1' then raise exception 'No tomó la ficha'; end if;
  perform public.update_butcher_customer(customer,'Ana',p_address=>'Calle nueva');
  if (select delivery_address from customer_charges where id=charge) is distinct from 'Calle 1' then raise exception 'Cambió la reimpresión'; end if;
  r := public.create_butcher_charge_with_items(customer,'00000000-0000-0000-0000-00000302b001',current_date,lines,p_delivery_address=>'  Puerta 2  ');
  if r->>'delivery_address' is distinct from 'Puerta 2' or (select address from customers where id=customer) <> 'Calle nueva' then raise exception 'Corrección incorrecta'; end if;
  r := public.create_butcher_charge_with_items(customer,'00000000-0000-0000-0000-00000302b001',current_date,lines,p_delivery_address=>'');
  if r->>'delivery_address' is not null then raise exception 'Vacío no respetado'; end if;
  a := repeat('Dirección extensa ',55);
  r := public.create_butcher_charge_with_items(customer,'00000000-0000-0000-0000-00000302b001',current_date,lines,p_delivery_address=>a);
  if (select delivery_address from customer_charges where id=(r->>'id')::uuid) is distinct from btrim(a) then raise exception 'Dirección truncada'; end if;
  r := public.create_customer_charge_with_items(customer,'00000000-0000-0000-0000-00000302b001',current_date,lines);
  if (select delivery_address from customer_charges where id=(r->>'id')::uuid) is not null then raise exception 'Se inventó dirección histórica'; end if;
  if (select count(*) from public.get_customer_charge_items((r->>'id')::uuid)) <> 1 then raise exception 'Detalle anterior roto'; end if;
  perform pg_temp.must_fail(format('select public.create_butcher_charge_with_items(%L,%L,current_date,%L,p_delivery_address=>%L)',customer,'00000000-0000-0000-0000-00000302b001',lines,repeat('x',1001)));
end $$;

-- Precio: cambia solo minorista, respeta precios manuales/zona, reglas e historial de Mostrador.
reset role;
do $$
declare l uuid; z uuid; p public.products; before_count int;
begin
  l := public.save_price_list(null,'Mayorista','retail',-10,true);
  z := public.save_price_zone(null,'Zona',-20,array['00000000-0000-0000-0000-00000302b002']::uuid[]);
  perform public.set_product_list_prices(jsonb_build_array(jsonb_build_object('product_id','00000000-0000-0000-0000-00000302d001','list_id',z,'price',180)));
  select count(*) into before_count from product_price_history where product_id='00000000-0000-0000-0000-00000302d001';
  perform public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',300.50);
  select * into p from products where id='00000000-0000-0000-0000-00000302d001';
  if p.cost <> 100 or p.price_retail <> 300.50 or public.price_list_price(p,l) <> 270 or public.price_list_price(p,z) <> 180 then raise exception 'Precio, costo, lista o zona incorrectos'; end if;
  if (select count(*) from product_price_history where product_id=p.id) <= before_count then raise exception 'Sin historial'; end if;
  if not exists(select 1 from audit_log where action='product.bulk_price_update' and new_data->>'count'='1') then raise exception 'Sin auditoría'; end if;
  perform public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001',p.id,0);
  perform public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001',p.id,300);
end $$;
set local role authenticated;
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',-1)$q$);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001','NaN')$q$);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d002',100)$q$);

-- Freezer: manual y etiqueta no mueven stock; venta real descuenta una vez y anulación devuelve.
do $$
declare n int; package uuid; sale uuid; shift uuid;
begin
  select count(*) into n from inventory_movements;
  perform public.freezer_store('00000000-0000-0000-0000-00000302b001','[{"product_id":"00000000-0000-0000-0000-00000302d001","quantity":1,"code":"2103020010000"},{"product_id":"00000000-0000-0000-0000-00000302d001","quantity":2}]');
  select id into package from freezer_packages where code is null;
  perform public.freezer_take_out(array[package],'Prueba');
  perform public.freezer_put_back(package);
  if (select count(*) from inventory_movements) <> n then raise exception 'Freezer manual movió stock'; end if;
  shift := (public.open_pos_shift('00000000-0000-0000-0000-00000302b001',0)->>'id')::uuid;
  sale := (public.create_pos_sale('00000000-0000-0000-0000-00000302b001',
    '[{"product_id":"00000000-0000-0000-0000-00000302d001","quantity":1,"scale_ticket":"FRZ-2103020010000"}]',
    '[{"account_id":"00000000-0000-0000-0000-00000302e001","amount":300}]',shift,0,0,gen_random_uuid())->>'sale_id')::uuid;
  if (select count(*) from inventory_movements where reference_id=sale and quantity=-1) <> 1 then raise exception 'Doble descuento o precio de Mostrador incorrecto'; end if;
  if (select count(*) from freezer_packages where pos_sale_id=sale and status='vendido') <> 1 then raise exception 'No salió la bolsa'; end if;
  perform public.void_pos_sale(sale,'Prueba',null);
  if exists(select 1 from freezer_packages where status='vendido') then raise exception 'Anular no devolvió'; end if;
  if (select sum(quantity) from inventory_movements where reference_id=sale) <> 0 then raise exception 'Anular no devolvió stock'; end if;
end $$;

-- Roles, sucursales, permisos recortados, empresa apagada y sistema ajeno.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a003',true);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',1)$q$);
select pg_temp.must_fail($q$select public.freezer_store('00000000-0000-0000-0000-00000302b002','[{"product_id":"00000000-0000-0000-0000-00000302d001","quantity":1}]')$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a004',true);
do $$ begin if exists(select 1 from freezer_packages) then raise exception 'Solo lectura accedió'; end if; end $$;
reset role;
update profiles set denied_permissions=array['freezer.manage','inventory.adjust'] where id='00000000-0000-0000-0000-00000302a002';
insert into freezer_packages(company_id,branch_id,product_id,quantity) values ('00000000-0000-0000-0000-00000302c001','00000000-0000-0000-0000-00000302b002','00000000-0000-0000-0000-00000302d001',1);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a003',true);
do $$ begin if exists(select 1 from freezer_packages where branch_id='00000000-0000-0000-0000-00000302b002') then raise exception 'Ve otro local'; end if; end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a002',true);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b001','00000000-0000-0000-0000-00000302d001',1)$q$);
select pg_temp.must_fail($q$select public.freezer_store('00000000-0000-0000-0000-00000302b001','[{"product_id":"00000000-0000-0000-0000-00000302d001","quantity":1}]')$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a005',true);
do $$ begin if public.freezer_enabled() or exists(select 1 from freezer_packages) then raise exception 'Sin feature accedió'; end if; end $$;
select pg_temp.must_fail($q$select public.freezer_store('00000000-0000-0000-0000-00000302b003','[{"product_id":"00000000-0000-0000-0000-00000302d001","quantity":1}]')$q$);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a006',true);
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b004','00000000-0000-0000-0000-00000302d001',1)$q$);
do $$ begin if public.freezer_enabled() then raise exception 'Se habilitó otro sistema'; end if; end $$;

-- Activación real por el mecanismo del panel, solo sobre empresas de prueba.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a001',true);
select pg_temp.must_fail($q$select public.set_company_feature('00000000-0000-0000-0000-00000302c002','freezer',true)$q$);
reset role;
insert into platform_admins(user_id) values ('00000000-0000-0000-0000-00000302a001');
set local role authenticated;
select public.set_company_feature('00000000-0000-0000-0000-00000302c002','freezer',true);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a005',true);
do $$ begin if not public.freezer_enabled() then raise exception 'El panel no lo habilitó'; end if; end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a001',true);
select public.set_company_feature('00000000-0000-0000-0000-00000302c002','freezer',false);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a005',true);
do $$ begin if public.freezer_enabled() then raise exception 'El panel no lo deshabilitó'; end if; end $$;

-- Encargado autorizado: precio, freezer y sucursal adicional del plan Empresa.
reset role;
update profiles set denied_permissions='{}' where id='00000000-0000-0000-0000-00000302a002';
insert into profile_branches(company_id,profile_id,branch_id) values
 ('00000000-0000-0000-0000-00000302c001','00000000-0000-0000-0000-00000302a002','00000000-0000-0000-0000-00000302b002');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000302a002',true);
select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b002','00000000-0000-0000-0000-00000302d002',250);
select public.freezer_store('00000000-0000-0000-0000-00000302b002','[{"product_id":"00000000-0000-0000-0000-00000302d002","quantity":1}]');
select pg_temp.must_fail($q$select public.freezer_store('00000000-0000-0000-0000-00000302b001','[{"product_id":"00000000-0000-0000-0000-00000302d002","quantity":1}]')$q$);
select pg_temp.must_fail($q$select public.butcher_caller('inventory.adjust','00000000-0000-0000-0000-00000302b002')$q$);
reset role;
update companies set features=features || array['no:freezer.manage','no:inventory.adjust'] where id='00000000-0000-0000-0000-00000302c001';
set local role authenticated;
do $$ begin if public.freezer_enabled() then raise exception 'Ignoró permiso recortado por empresa'; end if; end $$;
select pg_temp.must_fail($q$select public.update_butcher_retail_price('00000000-0000-0000-0000-00000302b002','00000000-0000-0000-0000-00000302d002',250)$q$);
rollback;
