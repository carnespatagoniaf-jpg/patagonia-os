\set ON_ERROR_STOP 1
begin;

insert into public.companies(id,name,client_number,plan,features) values
 ('00000000-0000-0000-0000-0000000c3021','Carnicería ficticia',9303,'full','{}'),
 ('00000000-0000-0000-0000-0000000c3022','Otra empresa',9304,'full','{sistema_supermercado}');
insert into public.branches(id,company_id,name) values
 ('00000000-0000-0000-0000-0000000c3023','00000000-0000-0000-0000-0000000c3021','Centro'),
 ('00000000-0000-0000-0000-0000000c3024','00000000-0000-0000-0000-0000000c3021','Norte'),
 ('00000000-0000-0000-0000-0000000c302e','00000000-0000-0000-0000-0000000c3022','Otro centro');
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000c3025','owner@c302.test'),
 ('00000000-0000-0000-0000-0000000c3026','cajero@c302.test'),
 ('00000000-0000-0000-0000-0000000c302f','super@c302.test');
insert into public.profiles(id,company_id,branch_id,full_name,role) values
 ('00000000-0000-0000-0000-0000000c3025','00000000-0000-0000-0000-0000000c3021','00000000-0000-0000-0000-0000000c3023','Dueño','owner'),
 ('00000000-0000-0000-0000-0000000c3026','00000000-0000-0000-0000-0000000c3021','00000000-0000-0000-0000-0000000c3023','Cajero','cashier'),
 ('00000000-0000-0000-0000-0000000c302f','00000000-0000-0000-0000-0000000c3022','00000000-0000-0000-0000-0000000c302e','Super','owner');
insert into public.products(id,company_id,code,name,unit,cost,price_retail) values
 ('00000000-0000-0000-0000-0000000c3027','00000000-0000-0000-0000-0000000c3021','1','Asado','kg',100,200),
 ('00000000-0000-0000-0000-0000000c3028','00000000-0000-0000-0000-0000000c3021','2','Vacío','kg',100,200),
 ('00000000-0000-0000-0000-0000000c3029','00000000-0000-0000-0000-0000000c3022','1','Otro','kg',100,200);
insert into public.scale_profiles(company_id,branch_id,scale_key,brand,family,weighed_format) values
 ('00000000-0000-0000-0000-0000000c3021','00000000-0000-0000-0000-0000000c3023','aura','Kretz','kretz',null),
 ('00000000-0000-0000-0000-0000000c3021','00000000-0000-0000-0000-0000000c3023','cuora','Systel','systel','20PPPPCCCCCC'),
 ('00000000-0000-0000-0000-0000000c3021','00000000-0000-0000-0000-0000000c3024','aura','Kretz','kretz',null);

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000c3025',true);
do $$
declare
  centro uuid := '00000000-0000-0000-0000-0000000c3023';
  norte uuid := '00000000-0000-0000-0000-0000000c3024';
  cfg1 jsonb := '{"weighed":"20PPPPCCCCII","decimals":0,"totalMode":"items","samples":{"weighed":[{"barcode":"2000050215186","plu":5,"quantity":0.215,"amount":18}]}}';
  cfg2 jsonb := '{"weighed":"20PPPPCCCCCC","decimals":0,"totalMode":"items","samples":{"weighed":[{"barcode":"2000050215186","plu":5,"quantity":21.518}]}}';
  asado jsonb := '[{"code":5,"name":"PLU 5","saleType":"P","prices":[200],"kind":"product","productId":"00000000-0000-0000-0000-0000000c3027"}]';
  vacio jsonb := '[{"code":5,"name":"PLU 5","saleType":"P","prices":[200],"kind":"product","productId":"00000000-0000-0000-0000-0000000c3028"}]';
  invalid jsonb := '[{"code":6,"name":"Otro PLU","saleType":"P","prices":[200],"kind":"product","productId":"00000000-0000-0000-0000-0000000c3029"}]';
  before jsonb;
  after jsonb;
  failed boolean;
begin
  if get_scale_ticket_pilot(norte)->>'enabled' is distinct from 'false' then raise exception 'El piloto no nació apagado'; end if;
  perform set_scale_ticket_pilot(centro,true);
  if publish_scale_ticket_pilot(centro,'aura',0,cfg1,asado) <> 1 or publish_scale_ticket_pilot(centro,'cuora',0,cfg2,vacio) <> 1 then
    raise exception 'La revisión inicial no quedó en 1';
  end if;
  before := get_scale_ticket_pilot(centro);
  if before#>>'{profiles,0,items,0,productId}' is distinct from asado#>>'{0,productId}'
    or before#>>'{profiles,1,items,0,productId}' is distinct from vacio#>>'{0,productId}'
    or before#>>'{profiles,0,pilot,verifiedRevision}' is distinct from '1' then raise exception 'No quedaron los dos vínculos con sus revisiones'; end if;
  failed := false;
  begin perform publish_scale_ticket_pilot(centro,'aura',1,cfg2,invalid); exception when others then failed := true; end;
  if not failed or get_scale_ticket_pilot(centro) is distinct from before then raise exception 'El vínculo ajeno dejó cambios parciales'; end if;
  failed := false;
  begin perform publish_scale_ticket_pilot(centro,'aura',1,jsonb_set(cfg1,'{samples,weighed,0,barcode}','"2000050215180"'),asado); exception when others then failed := true; end;
  if not failed then raise exception 'Se aceptó una muestra inválida'; end if;
  if publish_scale_ticket_pilot(centro,'aura',1,cfg2,asado) <> 2 then raise exception 'No avanzó la versión'; end if;
  after := get_scale_ticket_pilot(centro);
  if after#>'{profiles,1}' is distinct from before#>'{profiles,1}' or after#>>'{profiles,0,pilot,verifiedRevision}' is distinct from '2'
    or after#>>'{profiles,0,weighed}' is not null then raise exception 'La publicación tocó otro perfil o el lector anterior'; end if;
  if get_scale_ticket_pilot(norte)->>'enabled' is distinct from 'false' then raise exception 'Se activó otra sucursal'; end if;
  perform set_scale_ticket_pilot(centro,false);
  if get_scale_ticket_pilot(centro)->>'enabled' is distinct from 'false' then raise exception 'No volvió al lector anterior'; end if;
  perform set_scale_ticket_pilot(centro,true);
  if get_scale_ticket_pilot(centro) is distinct from after then raise exception 'Desactivar no debe borrar perfiles'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000c3026',true);
do $$
declare denied boolean := false;
begin
  if get_scale_ticket_pilot('00000000-0000-0000-0000-0000000c3023')->>'enabled' is distinct from 'true'
    or get_scale_ticket_pilot('00000000-0000-0000-0000-0000000c3024') is not null
    or get_scale_ticket_pilot('00000000-0000-0000-0000-0000000c302e') is not null then raise exception 'Alcance de lectura incorrecto'; end if;
  begin perform set_scale_ticket_pilot('00000000-0000-0000-0000-0000000c3023',false); exception when others then denied := true; end;
  if not denied then raise exception 'Un cajero pudo configurar el piloto'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000c302f',true);
do $$ begin
  if get_scale_ticket_pilot('00000000-0000-0000-0000-0000000c302e') is not null then raise exception 'El piloto aparece en supermercado'; end if;
end $$;

rollback;
