-- Deshace 248. OJO: borra los costos de la hacienda, los datos de faena a terceros y los subproductos cargados.
-- Antes, anular desde el Frigorífico los servicios cobrados y los subproductos que fueron a una cuenta corriente.
drop function if exists public.frigo_save_dt_costs(uuid, numeric, text, numeric, numeric, numeric, numeric);
drop function if exists public.frigo_set_dt_owner(uuid, uuid, text, numeric);
drop function if exists public.frigo_charge_service(uuid);
drop function if exists public.frigo_void_service(uuid);
drop function if exists public.frigo_add_byproduct(uuid, text, text, numeric, text, numeric, uuid, date, text);
drop function if exists public.frigo_void_byproduct(uuid, text);

-- Control de customer_charges como en la 169.
create or replace function public.customer_charges_frigo_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.amount = old.amount and new.customer_id = old.customer_id then
    return new;
  end if;
  if exists (select 1 from public.frigo_salidas where customer_charge_id = old.id and voided_at is null) then
    raise exception 'Esta entrega salió del Frigorífico: anulala desde Frigorífico → Salidas';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop table if exists public.frigo_byproducts;
alter table public.frigo_dts
  drop column if exists service_charge_id,
  drop column if exists service_price,
  drop column if exists service_basis,
  drop column if exists other_costs,
  drop column if exists freight,
  drop column if exists commission_pct,
  drop column if exists price,
  drop column if exists price_basis,
  drop column if exists live_kg,
  drop column if exists owner_customer_id;

-- frigo_create_salida: volver a aplicar la sección 8 de 169_frigorifico.sql (sin la entrega al dueño de la hacienda).
delete from public.schema_migrations where version = '248_frigorifico_costos_terceros';
