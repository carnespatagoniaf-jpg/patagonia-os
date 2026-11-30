-- Pruebas de la migración 232 (Sistema Frigorífico). Se deshace al final.
\set ON_ERROR_STOP 1
begin;

-- 'sistema_frigorifico' quedó en la lista de set_company_feature, sin perder las de antes.
do $$
declare v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_frigorifico''' in v_def) = 0 then raise exception 'set_company_feature no acepta sistema_frigorifico'; end if;
  if position('''reparto''' in v_def) = 0 or position('''frigorifico''' in v_def) = 0 or position('''freezer''' in v_def) = 0 then
    raise exception 'se perdieron claves de la lista';
  end if;
end $$;

-- Una empresa con las dos marcas (como la deja el panel) usa las tablas del frigorífico.
insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2321', 'Frigo F', 92321, 'estandar', '{sistema_frigorifico,frigorifico}');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000d2322', '00000000-0000-0000-0000-0000000d2321', 'Planta');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000d2323', 'duenio@f');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2323', '00000000-0000-0000-0000-0000000d2321', '00000000-0000-0000-0000-0000000d2322', 'Dueño F', 'owner');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2323', true);
do $$
begin
  perform count(*) from frigo_camaras;
end $$;
reset role;

select 'ok 232_sistema_frigorifico';
rollback;
