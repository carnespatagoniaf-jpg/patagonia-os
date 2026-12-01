-- 250: Sistema Fiambrería (pedido del dueño 30/11/2026). Quinto producto, junto a Comercial, Reparto (246),
-- Frigorífico (247) y Envasado (249): fiambrería, quesería o almacén que vende por peso con balanza pero compra la
-- mercadería hecha. Una empresa es Fiambrería si companies.features tiene 'sistema_fiambreria' (panel de plataforma,
-- selector "Sistema"). La web le arma un menú propio sin Despiece (nav.ts, fiambreriaNavGroups), muestra los precios
-- también por 100 g y le da una plantilla de productos de fiambrería en Importar. La base no cambia nada más.

do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_fiambreria''' in v_def) > 0 then return; end if;
  if position('''sistema_envasado''' in v_def) = 0 then
    raise exception 'set_company_feature no tiene la lista esperada (falta la 249)';
  end if;
  execute regexp_replace(v_def, '''sistema_envasado''', '''sistema_envasado'', ''sistema_fiambreria''');
end
$mig$;

insert into public.schema_migrations (version) values ('250_sistema_fiambreria') on conflict do nothing;
