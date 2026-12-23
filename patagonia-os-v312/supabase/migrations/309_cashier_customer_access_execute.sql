-- 308 usa esta función en políticas SELECT y en customer_balance.
-- PostgreSQL exige EXECUTE al rol que consulta para evaluar la política.
-- La función no recibe IDs y solo responde por el usuario autenticado.
revoke all on function public.cashier_customer_access() from public, anon;
grant execute on function public.cashier_customer_access() to authenticated;

insert into public.schema_migrations(version) values ('309_cashier_customer_access_execute') on conflict do nothing;
