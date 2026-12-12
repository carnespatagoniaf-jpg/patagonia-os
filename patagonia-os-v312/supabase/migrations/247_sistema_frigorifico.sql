-- 247: Sistema Frigorífico (pedido del dueño 29/11/2026). Tercer producto, junto a Comercial y Reparto (246): una
-- empresa es Frigorífico si companies.features tiene 'sistema_frigorifico' (se elige en el panel de plataforma, selector
-- "Sistema"). La web le arma un menú propio (nav.ts, frigoNavGroups): Frigorífico, Envasado, Clientes, Facturas y REC,
-- stock, compras, caja, deudas, empleados y reportes, sin Mostrador ni Despiece.
--
--   * La base no cambia nada más: las tablas frigo_* (169) siguen pidiendo 'frigorifico', y el panel prende las dos
--     marcas juntas al elegir Frigorífico (features/admin/company-system.ts).
--   * Las empresas que ya existen no cambian (ninguna tiene 'sistema_frigorifico'). Las que hoy usan la pantalla
--     Frigorífico siguen en Comercial con su pantalla, hasta que se las pase desde el panel.

-- La clave nueva en la lista de set_company_feature, inyectada en la definición viva (como 211, 214 y 246), justo
-- después de 'reparto' (246).
do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_frigorifico''' in v_def) > 0 then return; end if;
  if position('''reparto''' in v_def) = 0 then
    raise exception 'set_company_feature no tiene la lista esperada (falta la 246)';
  end if;
  execute regexp_replace(v_def, '''reparto''', '''reparto'', ''sistema_frigorifico''');
end
$mig$;

insert into public.schema_migrations (version) values ('247_sistema_frigorifico') on conflict do nothing;
