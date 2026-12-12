-- Pruebas de la migración 271 (contador solo mira en todas las tablas + reglas rápidas). Se deshace.
\set ON_ERROR_STOP 1
begin;

insert into companies (id, name, client_number, plan) values
  ('00000000-0000-0000-0000-0000000e2711', 'Carnicería 271', 92711, 'full');
insert into branches (id, company_id, name) values ('00000000-0000-0000-0000-0000000e2712', '00000000-0000-0000-0000-0000000e2711', 'Centro');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000e2713', 'contador@c271');
insert into profiles (id, company_id, branch_id, full_name, role) values
  ('00000000-0000-0000-0000-0000000e2713', '00000000-0000-0000-0000-0000000e2711', '00000000-0000-0000-0000-0000000e2712', 'Contador', 'accountant');

do $$
declare
  v_missing text;
  v_bare text;
  v_table text;
  v_blocked boolean;
begin
  -- Ninguna tabla sin el candado (fuera de las que se escriben solas).
  select string_agg(c.relname, ', ') into v_missing
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and c.relname not in ('page_usage', 'help_chat_usage', 'help_chat_unanswered', 'invoice_reader_usage', 'audit_log', 'schema_migrations')
    and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'zz_accountant_readonly');
  if v_missing is not null then raise exception 'Tablas sin zz_accountant_readonly: %', v_missing; end if;

  -- Ninguna regla con la empresa o el usuario calculados fila por fila.
  select string_agg(tablename || '.' || policyname, ', ') into v_bare
  from pg_policies
  where schemaname = 'public'
    and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ '(?<!SELECT )(?<!\.)(public\.)?current_company_id\(\)|(?<!SELECT )auth\.uid\(\)';
  if v_bare is not null then raise exception 'Reglas sin (select ...): %', v_bare; end if;

  -- El contador no puede escribir en tablas nuevas (aunque sea desde una función del sistema).
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000e2713', true);
  foreach v_table in array array['whatsapp_numbers', 'payment_terminals', 'scheduled_price_items', 'promotions', 'purchase_orders', 'online_stores'] loop
    v_blocked := false;
    begin
      execute format('delete from public.%I where false', v_table);
    exception when others then
      v_blocked := sqlerrm like '%Contador solo puede mirar%';
    end;
    if not v_blocked then raise exception 'El contador pudo escribir en %', v_table; end if;
  end loop;

  -- Un usuario que no es contador sigue escribiendo normal.
  perform set_config('request.jwt.claim.sub', '', true);
  delete from public.whatsapp_numbers where false;
end $$;

rollback;
