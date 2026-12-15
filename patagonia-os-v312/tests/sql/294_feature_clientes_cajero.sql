-- Pruebas de la migración 294 (pantalla a pedido 'clientes_cajero'). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000c2941', 'Carnicería', 9294, 'estandar', '{}');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000c2942', 'admin@patagonia');
insert into platform_admins (user_id) values ('00000000-0000-0000-0000-0000000c2942');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000c2942', true);
do $$
begin
  if not ('clientes_cajero' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c2941', 'clientes_cajero', true))) then
    raise exception 'no prendió clientes_cajero';
  end if;
  if not ('qr_mercado_pago' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c2941', 'qr_mercado_pago', true))) then
    raise exception 'se perdió qr_mercado_pago';
  end if;
  if 'clientes_cajero' = any(public.set_company_feature('00000000-0000-0000-0000-0000000c2941', 'clientes_cajero', false)) then
    raise exception 'no apagó clientes_cajero';
  end if;
end $$;

rollback;
