-- Deshace 247: saca 'sistema_frigorifico' de la lista de set_company_feature y la marca de las empresas que la tengan
-- (vuelven al menú Comercial; la pantalla Frigorífico y sus datos quedan).
do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_frigorifico''' in v_def) = 0 then return; end if;
  execute replace(v_def, ', ''sistema_frigorifico''', '');
end
$mig$;
update public.companies set features = array_remove(features, 'sistema_frigorifico') where 'sistema_frigorifico' = any(features);
delete from public.schema_migrations where version = '247_sistema_frigorifico';
