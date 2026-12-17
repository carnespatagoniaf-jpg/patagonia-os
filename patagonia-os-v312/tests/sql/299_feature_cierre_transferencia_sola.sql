-- Pruebas de la migración 299 (pantalla a pedido 'cierre_transferencia_sola'). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000c2991', 'Carnicería', 9299, 'estandar', '{}');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000c2992', 'admin@patagonia');
insert into platform_admins (user_id) values ('00000000-0000-0000-0000-0000000c2992');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000c2992', true);
do $$
begin
  if not ('cierre_transferencia_sola' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c2991', 'cierre_transferencia_sola', true))) then
    raise exception 'no prendió cierre_transferencia_sola';
  end if;
  if not ('qr_mercado_pago' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c2991', 'qr_mercado_pago', true))) then
    raise exception 'se perdió qr_mercado_pago';
  end if;
  if 'cierre_transferencia_sola' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c2991', 'cierre_transferencia_sola', false)) then
    raise exception 'no apagó cierre_transferencia_sola';
  end if;
end $$;

rollback;
