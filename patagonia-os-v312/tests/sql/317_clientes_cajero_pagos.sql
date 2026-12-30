\set ON_ERROR_STOP 1
begin;

insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000317c1','Carnicería 317',99317,'full',array['clientes_cajero_pagos']);
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-0000000317b1','00000000-0000-0000-0000-0000000317c1','Local');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000317a1','cajero@317'),
 ('00000000-0000-0000-0000-0000000317a2','dueno@317');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000317a1','00000000-0000-0000-0000-0000000317c1','00000000-0000-0000-0000-0000000317b1','Cajero','cashier'),
 ('00000000-0000-0000-0000-0000000317a2','00000000-0000-0000-0000-0000000317c1','00000000-0000-0000-0000-0000000317b1','Dueño','owner');
insert into products(id,company_id,code,name,unit,cost,price_retail) values
 ('00000000-0000-0000-0000-0000000317f1','00000000-0000-0000-0000-0000000317c1','317','Asado','kg',1000,5000);
insert into treasury_accounts(id,company_id,name,payment_method) values
 ('00000000-0000-0000-0000-0000000317f2','00000000-0000-0000-0000-0000000317c1','Efectivo','cash');

create function pg_temp.must_fail(p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then return; end;
  raise exception 'Se aceptó una operación prohibida: %',p_sql;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000317a1',true);

do $$
declare
  v_customer jsonb;
  v_customer_id uuid;
  v_charge jsonb;
  v_charge_id uuid;
  v_payment jsonb;
  v_payment_id uuid;
begin
  if not public.cashier_customer_access() then
    raise exception 'El cajero con clientes_cajero_pagos no puede consultar Clientes';
  end if;

  -- Crear y actualizar cliente (incluye número y dirección).
  v_customer := public.create_butcher_customer(
    '00000000-0000-0000-0000-0000000317b1','Juan Pérez','1111',null,null,null,'Av. Siempreviva 123'
  );
  v_customer_id := (v_customer->>'id')::uuid;

  perform public.update_butcher_customer(
    v_customer_id,'Juan Pérez Editado','2222',null,30,true,null,null,'Calle Falsa 456',55
  );

  -- Cargar venta a cuenta, editarla y registrar/editar/borrar pago.
  v_charge := public.create_butcher_charge_with_items(
    v_customer_id,'00000000-0000-0000-0000-0000000317b1',public.today_ar(),
    '[{"product_id":"00000000-0000-0000-0000-0000000317f1","quantity":1}]','Venta cajero',0,''
  );
  v_charge_id := (v_charge->>'id')::uuid;

  perform public.update_customer_charge(v_charge_id,public.today_ar(),5500,'Venta corregida');

  v_payment := public.register_customer_payment(
    v_customer_id,'00000000-0000-0000-0000-0000000317b1',public.today_ar(),
    2000,'00000000-0000-0000-0000-0000000317f2','Pago en efectivo'
  );
  v_payment_id := (v_payment->>'id')::uuid;

  perform public.update_customer_payment(
    v_payment_id,public.today_ar(),2500,'00000000-0000-0000-0000-0000000317f2','Pago corregido'
  );
  perform set_config('test.customer_317',v_customer_id::text,true);
  perform set_config('test.charge_317',v_charge_id::text,true);
  perform set_config('test.payment_317',v_payment_id::text,true);
end $$;

reset role;
-- Verificar permisos con movimientos reales y la sesión de cajero, no solo presencia textual del guard.
create function pg_temp.must_deny_role(p_sql text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm like 'No tenés permiso para esta acción.%' then return; end if;
    raise;
  end;
  raise exception 'Se aceptó una operación sin permiso: %',p_sql;
end $$;

reset role;
update profiles set denied_permissions=array['customers.payments'] where id='00000000-0000-0000-0000-0000000317a1';
set local role authenticated;
select pg_temp.must_deny_role(format('select public.update_customer_payment(%L,public.today_ar(),3000,%L,null)',current_setting('test.payment_317'),'00000000-0000-0000-0000-0000000317f2'));
select pg_temp.must_deny_role(format('select public.delete_customer_payment(%L)',current_setting('test.payment_317')));

reset role;
update profiles set denied_permissions='{}' where id='00000000-0000-0000-0000-0000000317a1';
update companies set features=array['clientes_cajero'] where id='00000000-0000-0000-0000-0000000317c1';
set local role authenticated;
select pg_temp.must_deny_role(format('select public.update_customer_charge(%L,public.today_ar(),6000,%L)',current_setting('test.charge_317'),'Sin permiso'));
select pg_temp.must_deny_role(format('select public.delete_customer_charge(%L)',current_setting('test.charge_317')));
select pg_temp.must_deny_role(format('select public.delete_customer_payment(%L)',current_setting('test.payment_317')));

reset role;
update companies set features=array['clientes_cajero_pagos'] where id='00000000-0000-0000-0000-0000000317c1';
set local role authenticated;
do $$ begin
  perform public.delete_customer_payment(current_setting('test.payment_317')::uuid);
  perform public.delete_customer_charge(current_setting('test.charge_317')::uuid);
  if public.delete_customer(current_setting('test.customer_317')::uuid) <> 'deleted' then
    raise exception 'El cajero con clientes_cajero_pagos no pudo eliminar el cliente';
  end if;
end $$;

-- Si se le niega customers.payments al usuario, no debe poder registrar pagos.
reset role;
insert into customers(id,company_id,branch_id,name) values
 ('00000000-0000-0000-0000-0000000317d1','00000000-0000-0000-0000-0000000317c1','00000000-0000-0000-0000-0000000317b1','Cliente 2');
update profiles set denied_permissions=array['customers.payments'] where id='00000000-0000-0000-0000-0000000317a1';
set local role authenticated;
select pg_temp.must_fail($sql$select public.register_customer_payment('00000000-0000-0000-0000-0000000317d1','00000000-0000-0000-0000-0000000317b1',public.today_ar(),100,'00000000-0000-0000-0000-0000000317f2',null)$sql$);

-- Si la empresa pasa a solo 'clientes_cajero', vuelve a bloquear pagos y alta de clientes.
reset role;
update profiles set denied_permissions='{}' where id='00000000-0000-0000-0000-0000000317a1';
update companies set features=array['clientes_cajero'] where id='00000000-0000-0000-0000-0000000317c1';
set local role authenticated;
select pg_temp.must_fail($sql$select public.register_customer_payment('00000000-0000-0000-0000-0000000317d1','00000000-0000-0000-0000-0000000317b1',public.today_ar(),100,'00000000-0000-0000-0000-0000000317f2',null)$sql$);
select pg_temp.must_fail($sql$select public.delete_customer('00000000-0000-0000-0000-0000000317d1')$sql$);

reset role;
rollback;
