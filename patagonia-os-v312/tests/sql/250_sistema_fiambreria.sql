-- Pruebas de la migración 250 (Sistema Fiambrería). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

do $$
declare v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_fiambreria''' in v_def) = 0 then raise exception 'set_company_feature no acepta sistema_fiambreria'; end if;
  if position('''sistema_envasado''' in v_def) = 0 or position('''sistema_frigorifico''' in v_def) = 0 or position('''reparto''' in v_def) = 0 then
    raise exception 'se perdieron claves de la lista';
  end if;
end $$;

select 'ok 250_sistema_fiambreria';
rollback;
