\set ON_ERROR_STOP 1
begin;

insert into companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000c3011','Carnicería de prueba',9301,'full','{}'),
 ('00000000-0000-0000-0000-0000000c3012','Supermercado de prueba',9302,'full','{sistema_supermercado}');
insert into branches(id,company_id,name) values
 ('00000000-0000-0000-0000-0000000c3013','00000000-0000-0000-0000-0000000c3011','Centro'),
 ('00000000-0000-0000-0000-0000000c3014','00000000-0000-0000-0000-0000000c3012','Centro');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000c3015','duenio@c301'),
 ('00000000-0000-0000-0000-0000000c3016','duenio@super301');
insert into profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000c3015','00000000-0000-0000-0000-0000000c3011','00000000-0000-0000-0000-0000000c3013','Dueño','owner'),
 ('00000000-0000-0000-0000-0000000c3016','00000000-0000-0000-0000-0000000c3012','00000000-0000-0000-0000-0000000c3014','Dueño','owner');
insert into products(id,company_id,code,name,unit,cost,price_retail) values
 ('00000000-0000-0000-0000-0000000c3017','00000000-0000-0000-0000-0000000c3011','1','Asado','kg',100,200),
 ('00000000-0000-0000-0000-0000000c3018','00000000-0000-0000-0000-0000000c3012','1','Arroz','unit',100,200);
insert into treasury_accounts(id,company_id,name,payment_method) values
 ('00000000-0000-0000-0000-0000000c3019','00000000-0000-0000-0000-0000000c3011','Efectivo','cash'),
 ('00000000-0000-0000-0000-0000000c301a','00000000-0000-0000-0000-0000000c3012','Efectivo','cash');

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000c3015',true);
do $$
declare v_shift uuid; v_first jsonb; v_retry jsonb; v_plain jsonb; v_key uuid := gen_random_uuid();
begin
  v_shift := (public.open_pos_shift('00000000-0000-0000-0000-0000000c3013',0)->>'id')::uuid;
  v_first := public.create_pos_sale_with_fiscal('00000000-0000-0000-0000-0000000c3013',
    '[{"product_id":"00000000-0000-0000-0000-0000000c3017","quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000c3019","amount":200}]',v_shift,0,0,v_key,
    '{"wanted":true,"customerCondition":"consumidor_final","doc":"12345678","name":"Ana"}');
  v_retry := public.create_pos_sale_with_fiscal('00000000-0000-0000-0000-0000000c3013',
    '[{"product_id":"00000000-0000-0000-0000-0000000c3017","quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000c3019","amount":200}]',v_shift,0,0,v_key,
    '{"wanted":true,"customerCondition":"consumidor_final","doc":"12345678","name":"Ana"}');
  if v_first->>'sale_id' <> v_retry->>'sale_id' then raise exception 'El reintento duplicó la venta'; end if;
  if (select count(*) from pos_sales where id=(v_first->>'sale_id')::uuid) <> 1 or
     (select count(*) from pos_fiscal_tasks where sale_id=(v_first->>'sale_id')::uuid) <> 1 or
     (select count(*) from pos_sale_payments where sale_id=(v_first->>'sale_id')::uuid) <> 1 or
     (select count(*) from inventory_movements where reference_type='pos_sale' and reference_id=(v_first->>'sale_id')::uuid) <> 1 then
    raise exception 'El reintento duplicó venta, pago o tarea';
  end if;
  if not exists(select 1 from pos_fiscal_tasks where sale_id=(v_first->>'sale_id')::uuid
    and customer_doc='12345678' and customer_name='Ana') then raise exception 'Se perdieron los datos fiscales'; end if;
  v_plain := public.create_pos_sale('00000000-0000-0000-0000-0000000c3013',
    '[{"product_id":"00000000-0000-0000-0000-0000000c3017","quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000c3019","amount":200}]',v_shift,0,0,gen_random_uuid());
  if exists(select 1 from pos_fiscal_tasks where sale_id=(v_plain->>'sale_id')::uuid) then raise exception 'Venta común creó tarea'; end if;
end $$;

-- Sin configuración fiscal, el trabajador registra el rechazo y la venta sigue cobrada.
select set_config('request.jwt.claim.role','service_role',true);
do $$
declare v_task pos_fiscal_tasks%rowtype; v_result jsonb;
begin
  select * into v_task from public.claim_pos_fiscal_tasks(3) limit 1;
  if v_task.id is null then raise exception 'El trabajador no tomó la tarea'; end if;
  v_result := public.ensure_pos_fiscal_invoice(v_task.id,v_task.claim_token);
  if v_result->>'status' <> 'rechazada' then raise exception 'No registró el rechazo fiscal: %',v_result; end if;
  if not exists(select 1 from pos_sales where id=v_task.sale_id) then raise exception 'El rechazo borró la venta cobrada'; end if;
  if (select status from pos_fiscal_tasks where id=v_task.id) <> 'rechazada' then raise exception 'La tarea no quedó rechazada'; end if;
end $$;

select set_config('request.jwt.claim.role','authenticated',true);
do $$
declare v_id uuid;
begin
  select id into v_id from pos_fiscal_tasks where status='rechazada' limit 1;
  perform public.correct_pos_fiscal_task(v_id,'consumidor_final','12345678','Ana corregida');
  if not exists(select 1 from pos_fiscal_tasks where id=v_id and status='pendiente' and customer_name='Ana corregida') then
    raise exception 'La corrección no reabrió la tarea';
  end if;
end $$;

select set_config('request.jwt.claim.role','service_role',true);
do $$
declare v_first pos_fiscal_tasks%rowtype; v_second pos_fiscal_tasks%rowtype; v_invoice uuid; v_result jsonb;
begin
  select * into v_first from public.claim_pos_fiscal_tasks(1) limit 1;
  if v_first.id is null then raise exception 'No retomó la tarea corregida'; end if;
  select * into v_second from public.claim_pos_fiscal_tasks(1) limit 1;
  if v_second.id is not null then raise exception 'Dos trabajadores tomaron la misma tarea'; end if;
  update pos_fiscal_tasks set claimed_at=now()-interval '6 minutes' where id=v_first.id;
  select * into v_second from public.claim_pos_fiscal_tasks(1) limit 1;
  if v_second.id <> v_first.id or v_second.claim_token = v_first.claim_token then
    raise exception 'No recuperó la tarea abandonada con un nuevo lease';
  end if;
  insert into invoices(company_id,branch_id,pos_sale_id,kind,letter,voucher_type,point_of_sale,status,
    customer_doc_type,customer_doc_number,customer_tax_condition,total,net,vat,vat_rate,created_by)
  values (v_second.company_id,'00000000-0000-0000-0000-0000000c3013',v_second.sale_id,'factura','C',11,1,'pendiente',
    96,'12345678','consumidor_final',200,200,0,0,'00000000-0000-0000-0000-0000000c3015') returning id into v_invoice;
  v_result := public.ensure_pos_fiscal_invoice(v_second.id,v_second.claim_token);
  if v_result->>'invoice_id' <> v_invoice::text or
     (select count(*) from invoices where pos_sale_id=v_second.sale_id and kind='factura' and status<>'rechazada') <> 1 then
    raise exception 'No recuperó el mismo documento pendiente';
  end if;
end $$;
select set_config('request.jwt.claim.role','authenticated',true);
do $$
declare v_task pos_fiscal_tasks%rowtype; v_result jsonb;
begin
  select * into v_task from pos_fiscal_tasks where invoice_id is not null limit 1;
  v_result := public.resume_pos_fiscal_task(v_task.id);
  if v_result->>'invoice_id' <> v_task.invoice_id::text or
     (select count(*) from invoices where pos_sale_id=v_task.sale_id and status<>'rechazada') <> 1 then
    raise exception 'El reintento manual duplicó la factura pendiente';
  end if;
end $$;

-- Una venta antigua se encuentra por importe aunque haya más de 200 nuevas.
insert into pos_sales(company_id,branch_id,total,created_by,created_at)
select '00000000-0000-0000-0000-0000000c3011','00000000-0000-0000-0000-0000000c3013',100,
 '00000000-0000-0000-0000-0000000c3015',now()-interval '1 day'
from generate_series(1,205);
insert into pos_sales(company_id,branch_id,total,created_by,created_at)
values ('00000000-0000-0000-0000-0000000c3011','00000000-0000-0000-0000-0000000c3013',777,
 '00000000-0000-0000-0000-0000000c3015',now()-interval '30 days');
do $$
begin
  if (select count(*) from public.list_uninvoiced_pos_sales('00000000-0000-0000-0000-0000000c3013','777',0,20)) <> 1 then
    raise exception 'No encontró la venta antigua por importe';
  end if;
  if (select count(*) from public.list_uninvoiced_pos_sales('00000000-0000-0000-0000-0000000c3013','',200,20)) < 5 then
    raise exception 'La paginación perdió ventas después de 200';
  end if;
end $$;

-- El mismo envoltorio cubre la venta con papeles de balanza.
insert into scale_profiles(company_id,branch_id,scale_key,brand)
values ('00000000-0000-0000-0000-0000000c3011','00000000-0000-0000-0000-0000000c3013','balanza-prueba','Systel');
do $$
declare v_shift uuid; v_sale jsonb; v_papers jsonb;
begin
  select id into v_shift from pos_shifts where branch_id='00000000-0000-0000-0000-0000000c3013' limit 1;
  v_papers := jsonb_build_array(jsonb_build_object('fingerprint','papel-301','ticket_date',public.today_ar(),
    'total',200,'articles',1,'repeat_confirmed',false,'items',jsonb_build_array(0)));
  v_sale := public.create_pos_sale_with_fiscal('00000000-0000-0000-0000-0000000c3013',
    '[{"description":"Venta libre de balanza","unit_price":200,"quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000c3019","amount":200}]',
    v_shift,0,0,gen_random_uuid(),
    '{"wanted":true,"customerCondition":"consumidor_final","doc":"12345678","name":"Balanza"}',
    'balanza-prueba',v_papers);
  if not exists(select 1 from pos_scale_paper_claims where sale_id=(v_sale->>'sale_id')::uuid) or
     not exists(select 1 from pos_fiscal_tasks where sale_id=(v_sale->>'sale_id')::uuid and customer_name='Balanza') then
    raise exception 'La venta con balanza no guardó papel y tarea en la misma transacción';
  end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000c3016',true);
do $$
declare v_shift uuid; v_sale jsonb;
begin
  v_shift := (public.open_pos_shift('00000000-0000-0000-0000-0000000c3014',0)->>'id')::uuid;
  v_sale := public.create_pos_sale('00000000-0000-0000-0000-0000000c3014',
    '[{"product_id":"00000000-0000-0000-0000-0000000c3018","quantity":1}]',
    '[{"account_id":"00000000-0000-0000-0000-0000000c301a","amount":200}]',v_shift,0,0,gen_random_uuid());
  if v_sale->>'sale_id' is null then raise exception 'La venta anterior de supermercado falló'; end if;
  begin
    perform public.create_pos_sale_with_fiscal('00000000-0000-0000-0000-0000000c3014',
      '[{"product_id":"00000000-0000-0000-0000-0000000c3018","quantity":1}]',
      '[{"account_id":"00000000-0000-0000-0000-0000000c301a","amount":200}]',v_shift,0,0,gen_random_uuid(),
      '{"wanted":true,"customerCondition":"consumidor_final","doc":"","name":""}');
    raise exception 'Supermercado aceptó el flujo nuevo';
  exception when others then
    if sqlerrm='Supermercado aceptó el flujo nuevo' then raise; end if;
  end;
  if exists(select 1 from pos_fiscal_tasks where company_id='00000000-0000-0000-0000-0000000c3012') then
    raise exception 'Se creó tarea de supermercado';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
do $$
declare v_task uuid;
begin
  if (select count(*) from public.pos_fiscal_tasks) <> 0 then
    raise exception 'RLS mostró tareas de otra empresa';
  end if;
  begin
    perform public.claim_pos_fiscal_tasks(1);
    raise exception 'Un usuario tomó tareas del trabajador';
  exception when others then
    if sqlerrm='Un usuario tomó tareas del trabajador' then raise; end if;
  end;
  select id into v_task from public.pos_fiscal_tasks where company_id='00000000-0000-0000-0000-0000000c3011' limit 1;
  if v_task is not null then raise exception 'Se filtró una tarea de otra empresa'; end if;
  begin
    perform public.list_uninvoiced_pos_sales('00000000-0000-0000-0000-0000000c3014');
    raise exception 'Supermercado usó la búsqueda de carnicerías';
  exception when others then
    if sqlerrm='Supermercado usó la búsqueda de carnicerías' then raise; end if;
  end;
end $$;
reset role;

rollback;
