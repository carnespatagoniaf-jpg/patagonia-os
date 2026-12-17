-- Auditoría del 02/12/2026, tanda 4 (C-07): cada local ve sus ventas y su caja también en la base.
--
-- Hasta ahora la separación por local la hacía la pantalla (el selector de sucursal). La base solo separaba por
-- empresa, así que un cajero o un encargado de un local, consultando por fuera de la pantalla, podía leer las ventas
-- y los turnos de los otros locales. Desde ahora:
--   - dueño, administrador y contador: ven todos los locales (como siempre);
--   - encargado, cajero, producción y "Solo mira": solo su local y los que tiene a cargo (profile_branches, plan
--     Empresa), la misma regla que my_branch_allowed (191).
-- Se agrega como regla RESTRICTIVA de lectura: se suma a las que ya están (empresa), no las reemplaza. Las funciones
-- del sistema (vender, cerrar turno, reportes) no cambian porque corren con sus propios permisos.
--
-- Tablas: ventas del mostrador y sus devoluciones, turnos de caja y sus vales/retiros, y las tablas viejas de caja.
-- NO se tocan la caja fuerte (pos_safe_deposits: en producción hay una compartida por dos locales), clientes,
-- cuentas corrientes, stock ni productos, que se comparten entre locales a propósito.

-- null = ve todos los locales. Si no tiene perfil, ninguno.
create or replace function public.my_branch_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p.id is null then '{}'::uuid[]
    when p.role in ('owner', 'admin', 'accountant') then null
    else array[p.branch_id] || coalesce(
      (select array_agg(pb.branch_id) from public.profile_branches pb
       where pb.profile_id = p.id and public.company_plan_allows('empresa')), '{}'::uuid[])
  end
  from (select 1) one
  left join public.profiles p on p.id = auth.uid() and p.active = true;
$$;
revoke all on function public.my_branch_ids() from public, anon;
grant execute on function public.my_branch_ids() to authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array['pos_sales', 'pos_sale_returns', 'pos_shifts', 'pos_shift_outflows',
                                 'shift_registers', 'cash_sessions', 'cash_movements', 'sales'] loop
    if to_regclass('public.' || v_table) is null then continue; end if;
    execute format('drop policy if exists %I on public.%I', v_table || '_branch_only', v_table);
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated using ('
      || '(select public.my_branch_ids()) is null or branch_id is null or branch_id = any ((select public.my_branch_ids())::uuid[]))',
      v_table || '_branch_only', v_table);
  end loop;
end $$;

insert into public.schema_migrations (version) values ('274_locales_separados_en_la_base') on conflict do nothing;
