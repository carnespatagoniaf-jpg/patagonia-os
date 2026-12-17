-- Auditoría del 02/12/2026, tanda 1 (C-01 y C-02). No cambia datos ni pantallas.
--
-- 1) Contador solo mira (C-01). La 155 le puso a cada tabla el trigger zz_accountant_readonly,
--    pero las tablas creadas después a veces lo trajeron y a veces no (en producción faltaba en
--    posnet, WhatsApp, precios programados, comprobantes de compra y reglas de supervisor). Se le
--    pone a toda tabla de public que no lo tenga, salvo las que se escriben solas al usar el
--    sistema (uso de páginas, ayuda, lector de facturas, auditoría, migraciones). Desde ahora
--    check-migrations.sh falla si una tabla nueva queda sin él.
--
-- 2) Reglas de acceso rápidas (C-02). La 131 dejó todas las reglas como
--    company_id = (select current_company_id()) para que Postgres calcule la empresa una vez por
--    consulta y no fila por fila. Las tablas nuevas (supermercado, frigorífico, reparto,
--    WhatsApp, cupones...) volvieron a la forma lenta: 65 reglas en producción. Se pasan todas a la
--    forma rápida; es la misma regla, solo cambia cuándo se calcula. check-migrations.sh también
--    lo controla desde ahora.

-- 1) ------------------------------------------------------------------ contador
do $$
declare
  v_table text;
begin
  for v_table in
    select c.relname
    from pg_class c
    where c.relnamespace = 'public'::regnamespace
      and c.relkind in ('r', 'p')
      and c.relname not in ('page_usage', 'help_chat_usage', 'help_chat_unanswered', 'invoice_reader_usage',
                            'audit_log', 'schema_migrations')
      and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'zz_accountant_readonly')
  loop
    execute format(
      'create trigger zz_accountant_readonly before insert or update or delete on public.%I for each statement execute function public.accountant_readonly_guard()',
      v_table
    );
  end loop;
end $$;

-- 2) ------------------------------------------------------------------ reglas
-- Solo toca las llamadas "sueltas": las que ya están adentro de un (SELECT ...) quedan igual.
do $$
declare
  r record;
  v_sql text;
  v_bare_company constant text := '(?<!SELECT )(?<!\.)(public\.)?current_company_id\(\)';
  v_bare_uid constant text := '(?<!SELECT )auth\.uid\(\)';
begin
  for r in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ (v_bare_company || '|' || v_bare_uid)
  loop
    v_sql := format('alter policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
    if r.qual is not null then
      v_sql := v_sql || ' using (' || regexp_replace(regexp_replace(r.qual,
        v_bare_company, '(select public.current_company_id())', 'g'),
        v_bare_uid, '(select auth.uid())', 'g') || ')';
    end if;
    if r.with_check is not null then
      v_sql := v_sql || ' with check (' || regexp_replace(regexp_replace(r.with_check,
        v_bare_company, '(select public.current_company_id())', 'g'),
        v_bare_uid, '(select auth.uid())', 'g') || ')';
    end if;
    execute v_sql;
  end loop;
end $$;

insert into public.schema_migrations (version) values ('271_auditoria_contador_y_reglas') on conflict do nothing;
