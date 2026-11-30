-- 234: Sistema Envasado (pedido del dueño 29/11/2026). Cuarto producto, junto a Comercial, Reparto (219) y
-- Frigorífico (232/233): la carnicería que deposta en una planta, envasa al vacío con etiqueta y vende en locales de
-- autoservicio. Una empresa es Envasado si companies.features tiene 'sistema_envasado' (panel de plataforma, selector
-- "Sistema"; el panel le pone el plan Planta, que es el que trae la pantalla Planta y los envíos entre locales).
-- La web le arma un menú propio (nav.ts, envasadoNavGroups).
--
-- Además, vencimientos: un paquete vencido (o en mal estado) se DA DE BAJA desde Planta → Vencimientos. Queda como
-- 'decomisado' y se carga un decomiso (stock_wastes, 151/152) por cada paquete: descuenta el stock del local donde
-- está (movimiento 'waste') y aparece en Reportes → Merma, como cualquier decomiso. Un paquete decomisado no se cobra
-- en Mostrador.

-- 1) La clave nueva en la lista de set_company_feature (como 219 y 232), después de 'sistema_frigorifico'.
do $mig$
declare
  v_def text := pg_get_functiondef('public.set_company_feature(uuid,text,boolean)'::regprocedure);
begin
  if position('''sistema_envasado''' in v_def) > 0 then return; end if;
  if position('''sistema_frigorifico''' in v_def) = 0 then
    raise exception 'set_company_feature no tiene la lista esperada (falta la 232)';
  end if;
  execute regexp_replace(v_def, '''sistema_frigorifico''', '''sistema_frigorifico'', ''sistema_envasado''');
end
$mig$;

-- 2) Paquetes: estado 'decomisado' y el decomiso que lo dio de baja.
alter table public.planta_packages drop constraint if exists planta_packages_status_check;
alter table public.planta_packages add constraint planta_packages_status_check
  check (status in ('en_planta', 'en_viaje', 'en_local', 'vendido', 'anulado', 'decomisado'));
alter table public.planta_packages add column if not exists stock_waste_id uuid references public.stock_wastes(id);

-- 3) Dar de baja paquetes (vencidos o en mal estado) de un local: un decomiso por paquete.
create or replace function public.planta_discard_packages(p_branch_id uuid, p_ids uuid[], p_reason text, p_notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_pkg record;
  v_waste uuid;
  v_count integer := 0;
  v_qty numeric := 0;
  v_ids uuid[];
  v_notes text := nullif(trim(coalesce(p_notes, '')), '');
begin
  select * into c from public.planta_caller(p_branch_id);
  if p_reason is null or p_reason not in ('vencido', 'mal_estado', 'roto', 'otro') then
    raise exception 'Elegí el motivo de la baja';
  end if;
  if p_reason = 'otro' and v_notes is null then raise exception 'Contá qué pasó (motivo "Otro")'; end if;
  select array_agg(distinct x) into v_ids from unnest(p_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then raise exception 'Elegí al menos un paquete'; end if;
  if cardinality(v_ids) > 500 then raise exception 'Son muchos paquetes juntos: hasta 500 por vez'; end if;

  for v_pkg in
    select p.id, p.code, p.product_id, p.quantity, p.status, p.branch_id
    from public.planta_packages p
    where p.company_id = c.company_id and p.id = any(v_ids)
    order by p.number
    for update
  loop
    if v_pkg.branch_id <> p_branch_id then raise exception 'El paquete % no está en este local', v_pkg.code; end if;
    if v_pkg.status not in ('en_planta', 'en_local') then
      raise exception 'El paquete % está %: no se puede dar de baja', v_pkg.code, replace(v_pkg.status, '_', ' ');
    end if;
    -- El decomiso de siempre (152): descuenta el stock del local y queda en Merma.
    v_waste := public.register_stock_waste(p_branch_id, v_pkg.product_id, v_pkg.quantity, p_reason,
                                           coalesce(v_notes, 'Paquete ' || v_pkg.code), null, v_pkg.code);
    update public.planta_packages
    set status = 'decomisado', stock_waste_id = v_waste, void_reason = left('Baja: ' || replace(p_reason, '_', ' ') || coalesce(' · ' || v_notes, ''), 200),
        voided_by = c.user_id, voided_at = now(), updated_at = now()
    where id = v_pkg.id;
    v_count := v_count + 1;
    v_qty := v_qty + v_pkg.quantity;
  end loop;
  if v_count <> cardinality(v_ids) then raise exception 'Algún paquete no existe'; end if;

  insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, new_data)
  values (c.company_id, p_branch_id, c.user_id, 'planta.discard_packages', 'planta_package', p_branch_id::text,
          jsonb_build_object('packages', v_count, 'quantity', v_qty, 'reason', p_reason, 'ids', v_ids));
  return jsonb_build_object('packages', v_count, 'quantity', v_qty);
end;
$$;
revoke all on function public.planta_discard_packages(uuid, uuid[], text, text) from public, anon;
grant execute on function public.planta_discard_packages(uuid, uuid[], text, text) to authenticated;

insert into public.schema_migrations (version) values ('234_sistema_envasado') on conflict do nothing;
