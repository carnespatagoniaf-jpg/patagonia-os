\set ON_ERROR_STOP 1
begin;

insert into public.companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000d3031','Carnicería manual de prueba',9531,'full','{}'),
 ('00000000-0000-0000-0000-0000000d3032','Otra empresa',9532,'full','{sistema_supermercado}');
insert into public.branches(id,company_id,name) values
 ('00000000-0000-0000-0000-0000000d3033','00000000-0000-0000-0000-0000000d3031','Centro'),
 ('00000000-0000-0000-0000-0000000d3034','00000000-0000-0000-0000-0000000d3032','Otro centro');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000d3035','owner303@manual.test'),
 ('00000000-0000-0000-0000-0000000d3036','caja303@manual.test'),
 ('00000000-0000-0000-0000-0000000d3037','otro303@manual.test');
insert into public.profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000d3035','00000000-0000-0000-0000-0000000d3031','00000000-0000-0000-0000-0000000d3033','Dueño','owner'),
 ('00000000-0000-0000-0000-0000000d3036','00000000-0000-0000-0000-0000000d3031','00000000-0000-0000-0000-0000000d3033','Cajero','cashier'),
 ('00000000-0000-0000-0000-0000000d3037','00000000-0000-0000-0000-0000000d3032','00000000-0000-0000-0000-0000000d3034','Dueño de otra empresa','owner');
insert into public.products(id,company_id,code,name,unit,cost,price_retail) values
 ('00000000-0000-0000-0000-0000000d3038','00000000-0000-0000-0000-0000000d3031','1','Asado','kg',100,200),
 ('00000000-0000-0000-0000-0000000d3039','00000000-0000-0000-0000-0000000d3032','1','Arroz','unit',100,200);
insert into public.treasury_accounts(id,company_id,name,payment_method) values
 ('00000000-0000-0000-0000-0000000d303a','00000000-0000-0000-0000-0000000d3031','Efectivo','cash'),
 ('00000000-0000-0000-0000-0000000d303b','00000000-0000-0000-0000-0000000d3032','Efectivo','cash');
insert into public.company_fiscal_settings(company_id,cuit,business_name,tax_condition,point_of_sale,enabled)
 values ('00000000-0000-0000-0000-0000000d3031','20329642330','Emisor ficticio','monotributo',1,true);

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000d3035',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;

do $$
declare
  branch uuid := '00000000-0000-0000-0000-0000000d3033';
  shift uuid := (public.open_pos_shift(branch,0)->>'id')::uuid;
  sale uuid;
  old_sale uuid;
  key uuid := gen_random_uuid();
  lines jsonb := '[{"product_id":"00000000-0000-0000-0000-0000000d3038","quantity":1}]';
  payments jsonb := '[{"account_id":"00000000-0000-0000-0000-0000000d303a","amount":200}]';
  draft jsonb := '{"customerCondition":"consumidor_final","doc":"12345678","name":"Ana Offline"}';
  other_draft jsonb := '{"customerCondition":"consumidor_final","doc":"12345679","name":"No reemplazar"}';
  rejected boolean;
  invoice uuid;
begin
  -- La caja que cobra puede subir el borrador. Eso no le da permisos para leer datos fiscales.
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000d3036',true);
  sale := (public.create_pos_sale_with_offline_invoice_draft(branch,lines,payments,shift,0,0,key,draft)->>'sale_id')::uuid;
  if (public.create_pos_sale_with_offline_invoice_draft(branch,lines,payments,shift,0,0,key,other_draft)->>'sale_id')::uuid is distinct from sale then
    raise exception 'Un reintento duplicó la venta';
  end if;
  rejected := false;
  begin perform public.get_pos_offline_invoice_draft(sale); exception when others then rejected := true; end;
  if not rejected then raise exception 'Un cajero pudo leer el borrador'; end if;

  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000d3035',true);
  if public.get_pos_offline_invoice_draft(sale) is distinct from draft then raise exception 'Se perdieron o cambiaron datos del borrador'; end if;
  if exists(select 1 from public.invoices where pos_sale_id=sale) then raise exception 'Sincronizar solicitó una factura'; end if;
  if (select count(*) from public.pos_sale_payments where sale_id=sale) <> 1
    or (select count(*) from public.inventory_movements where reference_type='pos_sale' and reference_id=sale) <> 1 then
    raise exception 'El reintento duplicó pago o movimiento de stock';
  end if;

  old_sale := (public.create_pos_sale(branch,lines,payments,shift,0,0,gen_random_uuid())->>'sale_id')::uuid;
  if public.get_pos_offline_invoice_draft(old_sale) is not null then raise exception 'El circuito anterior creó un borrador'; end if;

  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000d3037',true);
  if public.get_pos_offline_invoice_draft(sale) is not null then raise exception 'Se leyó el borrador de otra empresa'; end if;
  rejected := false;
  begin
    perform public.create_pos_sale_with_offline_invoice_draft('00000000-0000-0000-0000-0000000d3034','[]','[]',shift,0,0,key,draft);
  exception when others then rejected := sqlerrm = 'Borrador offline no disponible para esta sucursal'; end;
  if not rejected then raise exception 'Supermercado no quedó aislado del borrador'; end if;

  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000d3035',true);
  -- Equivale a la confirmación existente de usuario; no se contacta ARCA desde SQL.
  invoice := (public.request_invoice(sale,draft->>'customerCondition',draft->>'doc',draft->>'name')->>'invoice_id')::uuid;
  if invoice is null or (select count(*) from public.invoices where pos_sale_id=sale and status='pendiente') <> 1 then
    raise exception 'La acción manual no creó una única solicitud';
  end if;
  if public.get_pos_offline_invoice_draft(sale) is not null then raise exception 'Se ofrece precarga cuando ya hay factura activa'; end if;
end;
$$;

rollback;
