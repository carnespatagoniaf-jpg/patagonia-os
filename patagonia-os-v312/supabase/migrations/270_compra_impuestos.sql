-- 270: Impuestos de la factura en la compra (pedido del dueño 02/12/2026, cliente El SHOPPING de la carne).
--
-- Al leer una factura A con foto/PDF los renglones vienen SIN IVA (está bien: el costo del producto para un responsable
-- inscripto es sin IVA). Pero la compra guardaba como total solo la suma de los renglones, así que la deuda con el
-- proveedor quedaba sin el IVA ni las percepciones: el cliente pagó la factura completa ($84.887,46) y el sistema le
-- mostraba $21.516 a favor.
--
-- Ahora la compra tiene `tax_amount` (IVA + percepciones + otros impuestos del papel):
--   * purchases.total = suma de renglones + tax_amount  → lo que se le debe al proveedor (supplier_balance no cambia).
--   * El costo de los productos y el stock NO cambian: salen de los renglones, como siempre.
--   * create_purchase_with_taxes = create_purchase_transaction (sin tocarla) + los impuestos, todo en una transacción.
--   * set_purchase_taxes corrige los impuestos de una compra ya cargada (Compras → Ver).
--   * update_purchase_item (inyectada) recalcula el total sumando los impuestos, para no perderlos al editar un renglón.

alter table public.purchases add column if not exists tax_amount numeric(14,2) not null default 0;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'purchases_tax_amount_check') then
    alter table public.purchases add constraint purchases_tax_amount_check check (tax_amount >= 0);
  end if;
end
$$;

create or replace function public.set_purchase_taxes(p_purchase_id uuid, p_tax_amount numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_company_id uuid;
  v_purchase public.purchases%rowtype;
  v_lines numeric(14,2);
  v_tax numeric(14,2) := round(coalesce(p_tax_amount, 0), 2);
  v_total numeric(14,2);
begin
  perform public.require_role('{owner,admin,manager}'::text[]);
  if v_user_id is null then
    raise exception 'Usuario no autenticado';
  end if;
  select company_id into v_company_id from public.profiles where id = v_user_id and active = true;
  if v_company_id is null then
    raise exception 'Perfil inválido';
  end if;

  select * into v_purchase from public.purchases
  where id = p_purchase_id and company_id = v_company_id
  for update;
  if v_purchase.id is null then
    raise exception 'Compra inválida';
  end if;
  if v_purchase.status <> 'active' then
    raise exception 'Esa compra está anulada: no se puede editar.';
  end if;

  select coalesce(sum(line_total), 0) into v_lines from public.purchase_items where purchase_id = p_purchase_id;
  if v_tax < 0 then
    raise exception 'Los impuestos no pueden ser negativos';
  end if;
  -- Un error de tipeo (un cero de más) no puede inflar la deuda: los impuestos nunca superan lo comprado.
  if v_tax > v_lines then
    raise exception 'Los impuestos (%) no pueden ser más que lo comprado (%). Revisá el número.', v_tax, v_lines;
  end if;

  v_total := v_lines + v_tax;
  update public.purchases set tax_amount = v_tax, total = v_total where id = p_purchase_id;

  if v_tax <> v_purchase.tax_amount then
    insert into public.audit_log (company_id, branch_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (v_company_id, v_purchase.branch_id, v_user_id, 'purchase.taxes', 'purchase', p_purchase_id,
      jsonb_build_object('tax_amount', v_purchase.tax_amount, 'total', v_purchase.total),
      jsonb_build_object('tax_amount', v_tax, 'total', v_total));
  end if;

  return jsonb_build_object('id', p_purchase_id, 'tax_amount', v_tax, 'total', v_total);
end;
$$;
revoke all on function public.set_purchase_taxes(uuid, numeric) from public, anon;
grant execute on function public.set_purchase_taxes(uuid, numeric) to authenticated;

create or replace function public.create_purchase_with_taxes(
  p_branch_id uuid,
  p_supplier_id uuid,
  p_purchase_date date,
  p_invoice_number text,
  p_items jsonb,
  p_tax_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_taxes jsonb;
begin
  v_result := public.create_purchase_transaction(p_branch_id, p_supplier_id, p_purchase_date, p_invoice_number, p_items);
  if coalesce(p_tax_amount, 0) <> 0 then
    v_taxes := public.set_purchase_taxes((v_result->>'id')::uuid, p_tax_amount);
    v_result := v_result || jsonb_build_object('total', v_taxes->'total', 'tax_amount', v_taxes->'tax_amount');
  end if;
  return v_result;
end;
$$;
revoke all on function public.create_purchase_with_taxes(uuid, uuid, date, text, jsonb, numeric) from public, anon;
grant execute on function public.create_purchase_with_taxes(uuid, uuid, date, text, jsonb, numeric) to authenticated;

-- Editar un renglón no tiene que borrar los impuestos de la compra.
do $mig$
declare
  v_def text := pg_get_functiondef('public.update_purchase_item(uuid,numeric,numeric)'::regprocedure);
  v_old constant text := 'update public.purchases set total = v_new_total where id = v_purchase_id;';
begin
  if position('tax_amount' in v_def) > 0 then return; end if;
  if position(v_old in v_def) = 0 then
    raise exception 'update_purchase_item no tiene la forma esperada';
  end if;
  execute replace(v_def, v_old,
    'select v_new_total + coalesce(tax_amount, 0) into v_new_total from public.purchases where id = v_purchase_id;' || E'\n  ' || v_old);
end
$mig$;

insert into public.schema_migrations (version) values ('270_compra_impuestos') on conflict do nothing;
