-- Pruebas de la migración 241 (WhatsApp viene con el plan Full). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan, features) values
  ('00000000-0000-0000-0000-0000000d2411', 'Full 241', 99411, 'full', '{}'),
  ('00000000-0000-0000-0000-0000000d2412', 'Estándar 241', 99412, 'estandar', '{}'),
  ('00000000-0000-0000-0000-0000000d2413', 'Estándar con pedido 241', 99413, 'estandar', array['whatsapp']),
  ('00000000-0000-0000-0000-0000000d2414', 'Empresa 241', 99414, 'empresa', '{}');
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-0000000d241a', '00000000-0000-0000-0000-0000000d2411', 'A'),
  ('00000000-0000-0000-0000-0000000d241b', '00000000-0000-0000-0000-0000000d2412', 'B'),
  ('00000000-0000-0000-0000-0000000d241c', '00000000-0000-0000-0000-0000000d2413', 'C'),
  ('00000000-0000-0000-0000-0000000d241d', '00000000-0000-0000-0000-0000000d2414', 'D');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000d2415', 'full@241'), ('00000000-0000-0000-0000-0000000d2416', 'est@241'),
  ('00000000-0000-0000-0000-0000000d2417', 'estped@241'), ('00000000-0000-0000-0000-0000000d2418', 'emp@241');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000d2415', '00000000-0000-0000-0000-0000000d2411', '00000000-0000-0000-0000-0000000d241a', 'Full', 'owner'),
  ('00000000-0000-0000-0000-0000000d2416', '00000000-0000-0000-0000-0000000d2412', '00000000-0000-0000-0000-0000000d241b', 'Est', 'owner'),
  ('00000000-0000-0000-0000-0000000d2417', '00000000-0000-0000-0000-0000000d2413', '00000000-0000-0000-0000-0000000d241c', 'EstPed', 'cashier'),
  ('00000000-0000-0000-0000-0000000d2418', '00000000-0000-0000-0000-0000000d2414', '00000000-0000-0000-0000-0000000d241d', 'Emp', 'manager');

set local role authenticated;

-- Full, Empresa y el Estándar con la pantalla a pedido pueden; el Estándar sin pedido no.
do $$
declare v_user text; v_expected boolean; v_ok boolean;
begin
  for v_user, v_expected in values
    ('00000000-0000-0000-0000-0000000d2415', true), ('00000000-0000-0000-0000-0000000d2416', false),
    ('00000000-0000-0000-0000-0000000d2417', true), ('00000000-0000-0000-0000-0000000d2418', true)
  loop
    perform set_config('request.jwt.claim.sub', v_user, true);
    if public.whatsapp_enabled() is distinct from v_expected then raise exception 'whatsapp_enabled % para %', not v_expected, v_user; end if;
    begin
      perform public.whatsapp_web_status();
      v_ok := true;
    exception when others then
      v_ok := false;
    end;
    if v_ok is distinct from v_expected then raise exception 'whatsapp_web_status % para %', v_ok, v_user; end if;
  end loop;
end $$;

-- El dueño Full conecta su WhatsApp sin que nadie le prenda nada.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2415', true);
do $$
begin
  perform public.whatsapp_web_connect(null);
  if (select count(*) from public.whatsapp_web_status()) <> 1 then raise exception 'conectar en Full'; end if;
end $$;

-- Baja a Estándar: ya no puede usarlo ni ver lo que tenía.
reset role;
update public.companies set plan = 'estandar' where id = '00000000-0000-0000-0000-0000000d2411';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000d2415', true);
do $$
begin
  if public.whatsapp_enabled() then raise exception 'sigue prendido al bajar de plan'; end if;
  if exists (select 1 from public.whatsapp_numbers) then raise exception 've los números al bajar de plan'; end if;
end $$;

select 'OK 241' as resultado;
rollback;
