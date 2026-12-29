-- Frigorífico incluido en Full y superiores; la marca sigue sirviendo en planes menores.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d3141', 'Full 314', 9993141, 'full', '{}'),
  ('00000000-0000-0000-0000-0000000d3142', 'Estándar 314', 9993142, 'estandar', '{}'),
  ('00000000-0000-0000-0000-0000000d3143', 'Estándar pedido 314', 9993143, 'estandar', '{frigorifico}'),
  ('00000000-0000-0000-0000-0000000d3144', 'Empresa 314', 9993144, 'empresa', '{}'),
  ('00000000-0000-0000-0000-0000000d3145', 'Planta 314', 9993145, 'planta', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d314a', '00000000-0000-0000-0000-0000000d3141', 'A'),
  ('00000000-0000-0000-0000-0000000d314b', '00000000-0000-0000-0000-0000000d3142', 'B'),
  ('00000000-0000-0000-0000-0000000d314c', '00000000-0000-0000-0000-0000000d3143', 'C'),
  ('00000000-0000-0000-0000-0000000d314d', '00000000-0000-0000-0000-0000000d3144', 'D'),
  ('00000000-0000-0000-0000-0000000d314e', '00000000-0000-0000-0000-0000000d3145', 'E');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d3141', 'full@314'),
  ('00000000-0000-0000-0000-0000000d3142', 'est@314'),
  ('00000000-0000-0000-0000-0000000d3143', 'pedido@314'),
  ('00000000-0000-0000-0000-0000000d3144', 'empresa@314'),
  ('00000000-0000-0000-0000-0000000d3145', 'planta@314'),
  ('00000000-0000-0000-0000-0000000d3146', 'cajero@314');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d3141', '00000000-0000-0000-0000-0000000d3141', '00000000-0000-0000-0000-0000000d314a', 'Full', 'owner'),
  ('00000000-0000-0000-0000-0000000d3142', '00000000-0000-0000-0000-0000000d3142', '00000000-0000-0000-0000-0000000d314b', 'Estándar', 'owner'),
  ('00000000-0000-0000-0000-0000000d3143', '00000000-0000-0000-0000-0000000d3143', '00000000-0000-0000-0000-0000000d314c', 'Pedido', 'owner'),
  ('00000000-0000-0000-0000-0000000d3144', '00000000-0000-0000-0000-0000000d3144', '00000000-0000-0000-0000-0000000d314d', 'Empresa', 'manager'),
  ('00000000-0000-0000-0000-0000000d3145', '00000000-0000-0000-0000-0000000d3145', '00000000-0000-0000-0000-0000000d314e', 'Planta', 'admin'),
  ('00000000-0000-0000-0000-0000000d3146', '00000000-0000-0000-0000-0000000d3141', '00000000-0000-0000-0000-0000000d314a', 'Cajero', 'cashier');

-- Cada cámara pertenece a una empresa: prueba que RLS permite leer solo la propia.
insert into frigo_camaras (company_id, number, name) values
  ('00000000-0000-0000-0000-0000000d3141', 1, 'Full'),
  ('00000000-0000-0000-0000-0000000d3142', 1, 'Estándar'),
  ('00000000-0000-0000-0000-0000000d3143', 1, 'Pedido');

set local role authenticated;
do $$
declare
  v_user text;
  v_expected boolean;
begin
  for v_user, v_expected in values
    ('00000000-0000-0000-0000-0000000d3141', true),
    ('00000000-0000-0000-0000-0000000d3142', false),
    ('00000000-0000-0000-0000-0000000d3143', true),
    ('00000000-0000-0000-0000-0000000d3144', true),
    ('00000000-0000-0000-0000-0000000d3145', true)
  loop
    perform set_config('request.jwt.claim.sub', v_user, true);
    if public.frigo_enabled() is distinct from v_expected then raise exception 'frigo_enabled incorrecto para %', v_user; end if;
    if (select count(*) from public.frigo_camaras) <> (case when v_user in
      ('00000000-0000-0000-0000-0000000d3141', '00000000-0000-0000-0000-0000000d3143') then 1 else 0 end) then
      raise exception 'RLS incorrecta para %', v_user;
    end if;
    if v_expected then
      perform public.frigo_save_camara(null, 2, 'Nueva cámara');
    else
      begin
        perform public.frigo_save_camara(null, 2, 'No permitida');
        raise exception 'Estándar sin marca pudo escribir';
      exception when others then
        if sqlerrm = 'Estándar sin marca pudo escribir' then raise; end if;
      end;
    end if;
  end loop;
end $$;

-- En Full la marca no es necesaria; al bajar el plan se pierde el acceso.
reset role;
update public.companies set plan = 'estandar' where id = '00000000-0000-0000-0000-0000000d3141';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d3141', true);
do $$
begin
  if public.frigo_enabled() then raise exception 'Frigorífico siguió activo al bajar de plan'; end if;
  if exists (select 1 from public.frigo_camaras) then raise exception 'RLS dejó leer al bajar de plan'; end if;
end $$;

-- El cajero de una empresa Full puede leer los datos de su empresa, pero no escribir por RPC.
reset role;
update public.companies set plan = 'full' where id = '00000000-0000-0000-0000-0000000d3141';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d3146', true);
do $$
begin
  if not public.frigo_enabled() then raise exception 'Full sin acceso'; end if;
  begin
    perform public.frigo_save_camara(null, 3, 'No permitida');
    raise exception 'Cajero pudo escribir';
  exception when others then
    if sqlerrm = 'Cajero pudo escribir' then raise; end if;
  end;
end $$;

select 'OK 314_frigorifico_plan_full' as resultado;
rollback;
