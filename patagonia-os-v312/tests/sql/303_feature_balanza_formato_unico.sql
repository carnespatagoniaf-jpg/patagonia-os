-- Pruebas de la migración 303 (pantalla a pedido 'balanza_formato_unico'). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000c3031', 'Carnicería', 9303, 'estandar', '{}');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000c3032', 'admin@patagonia');
insert into platform_admins (user_id) values ('00000000-0000-0000-0000-0000000c3032');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000c3032', true);
do $$
begin
  if not ('balanza_formato_unico' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c3031', 'balanza_formato_unico', true))) then
    raise exception 'no prendió balanza_formato_unico';
  end if;
  if not ('cierre_transferencia_sola' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c3031', 'cierre_transferencia_sola', true))) then
    raise exception 'se perdió cierre_transferencia_sola';
  end if;
  if 'balanza_formato_unico' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c3031', 'balanza_formato_unico', false)) then
    raise exception 'no apagó balanza_formato_unico';
  end if;
end $$;

rollback;
