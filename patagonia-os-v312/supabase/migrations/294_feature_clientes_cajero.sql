-- 294: Pantalla a pedido 'clientes_cajero' (companies.features): el cajero entra a Clientes para ver la cuenta
-- corriente de cada cliente y cargar ventas a cuenta. Pedido de Súper carnes luma (14/12/2026).
-- Se prende desde el panel de plataforma ("Pantallas a pedido").
--
-- Solo web (permissions.ts): la base ya lo permitía. Los clientes, ventas a cuenta y pagos se leen por empresa (RLS),
-- crear clientes y ventas a cuenta no pide rol, y editar o borrar ventas y pagos ya exige dueño/admin (178).
-- Acá solo se suma la clave a la lista de set_company_feature, inyectada en la definición viva (como la 211),
-- así no se pisa una clave que se haya sumado después.

do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''clientes_cajero''' in v_def) > 0 then return; end if;
  if v_def !~ '''qr_mercado_pago''\)' then raise exception 'set_company_feature no tiene la lista esperada'; end if;
  execute regexp_replace(v_def, '''qr_mercado_pago''\)', '''qr_mercado_pago'', ''clientes_cajero'')');
end
$mig$;

insert into public.schema_migrations (version) values ('294_feature_clientes_cajero') on conflict do nothing;
