\set ON_ERROR_STOP 1
begin;

insert into companies (id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000316c1','Carnicería balanza 316',99316,'full',array['venta_cuenta_mostrador']);
insert into branches (id,company_id,name) values
 ('00000000-0000-0000-0000-0000000316b1','00000000-0000-0000-0000-0000000316c1','Centro');
insert into auth.users (id,email) values
 ('00000000-0000-0000-0000-0000000316a1','cajero@316');
insert into profiles (id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000316a1','00000000-0000-0000-0000-0000000316c1','00000000-0000-0000-0000-0000000316b1','Cajero','cashier');
insert into products (id,company_id,code,name,unit,cost,price_retail) values
 ('00000000-0000-0000-0000-0000000316f1','00000000-0000-0000-0000-0000000316c1','316','Pulpa/Nalga','kg',10000,20000);
insert into customers (id,company_id,branch_id,name) values
 ('00000000-0000-0000-0000-0000000316d1','00000000-0000-0000-0000-0000000316c1','00000000-0000-0000-0000-0000000316b1','Cliente local');
insert into pos_shifts (id,company_id,branch_id,status,opened_by) values
 ('00000000-0000-0000-0000-0000000316e1','00000000-0000-0000-0000-0000000316c1','00000000-0000-0000-0000-0000000316b1','open','00000000-0000-0000-0000-0000000316a1');

create function pg_temp.must_fail(p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then return; end;
  raise exception 'Se aceptó una operación prohibida: %',p_sql;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000316a1',true);
select public.create_pos_account_sale(
 '00000000-0000-0000-0000-0000000316d1','00000000-0000-0000-0000-0000000316b1',
 '00000000-0000-0000-0000-0000000316e1',
 '[{"product_id":"00000000-0000-0000-0000-0000000316f1","quantity":1.13,"unit_price":19999.12,"discount_amount":0,"source":"scale","scale_tickets":1,"scale_amount":22599,"charged_amount":22599,"scale_ticket":"systel:316:1"},
   {"product_id":"00000000-0000-0000-0000-0000000316f1","quantity":0.75,"unit_price":18000,"discount_amount":0,"source":"scale","scale_tickets":1,"list_discount":1500}]',
 0,36099,'00000000-0000-0000-0000-0000000316f2');
select public.create_pos_account_sale(
 '00000000-0000-0000-0000-0000000316d1','00000000-0000-0000-0000-0000000316b1',
 '00000000-0000-0000-0000-0000000316e1',
 '[{"product_id":"00000000-0000-0000-0000-0000000316f1","quantity":1.13,"unit_price":19999.12,"discount_amount":0,"source":"scale","scale_tickets":1,"scale_amount":22599,"charged_amount":22599,"scale_ticket":"systel:316:1"},
   {"product_id":"00000000-0000-0000-0000-0000000316f1","quantity":0.75,"unit_price":18000,"discount_amount":0,"source":"scale","scale_tickets":1,"list_discount":1500}]',
 0,36099,'00000000-0000-0000-0000-0000000316f2');
select pg_temp.must_fail($sql$select public.create_pos_account_sale(
 '00000000-0000-0000-0000-0000000316d1','00000000-0000-0000-0000-0000000316b1',
 '00000000-0000-0000-0000-0000000316e1',
 '[{"product_id":"00000000-0000-0000-0000-0000000316f1","quantity":1.13,"unit_price":19999.12,"discount_amount":0,"source":"scale","scale_amount":22599,"charged_amount":22599,"scale_ticket":"systel:316:1"}]',
 0,22599,'00000000-0000-0000-0000-0000000316f3')$sql$);
reset role;

do $$
declare v numeric;
begin
  select coalesce(sum(amount),0) into v from customer_charges where company_id='00000000-0000-0000-0000-0000000316c1';
  if v <> 36099 then raise exception 'Cargo incorrecto o duplicado: %',v; end if;
  select coalesce(sum(quantity),0) into v from inventory_movements where reference_type='customer_charge' and company_id='00000000-0000-0000-0000-0000000316c1';
  if v <> -1.88 then raise exception 'Stock incorrecto: %',v; end if;
  select line_total into v from customer_charge_items where scale_ticket='systel:316:1';
  if v <> 22599 then raise exception 'Se perdió el importe exacto de balanza: %',v; end if;
  select (public.scale_control_totals(array['00000000-0000-0000-0000-0000000316e1'::uuid])->>'system_amount')::numeric into v;
  if v <> 37599 then raise exception 'Falta la venta a cuenta en control de balanza: %',v; end if;
  select count(*) into v from pos_sales where company_id='00000000-0000-0000-0000-0000000316c1';
  if v <> 0 then raise exception 'Se creó una venta cobrada'; end if;
  select count(*) into v from treasury_movements where company_id='00000000-0000-0000-0000-0000000316c1';
  if v <> 0 then raise exception 'Se registró dinero en caja'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000316a1',true);
do $$
begin
  if public.charged_pos_scale_ticket_keys(array['systel:316:1']) <> array['systel:316:1'] then
    raise exception 'El escáner no detecta el ticket vendido a cuenta';
  end if;
  if public.find_scale_ticket_sale('00000000-0000-0000-0000-0000000316e1',
    '00000000-0000-0000-0000-0000000316f1',1.13,22599) is null then
    raise exception 'La advertencia de ticket repetido no detecta la venta a cuenta';
  end if;
end $$;
reset role;
rollback;
