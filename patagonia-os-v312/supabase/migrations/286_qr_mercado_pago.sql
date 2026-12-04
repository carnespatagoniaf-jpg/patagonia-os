-- 286: QR de Mercado Pago integrado en la caja (a pedido: companies.features 'qr_mercado_pago'; dueño 04/12: primero
--      Carnes Patagonia).
--
-- Al cobrar con la cuenta del QR, la caja pide a Mercado Pago un QR con el importe de la venta (API de Orders, tipo
-- "qr", modo dinámico) y lo muestra en pantalla; el cliente lo escanea con su celular y recién con el pago acreditado
-- se guarda la venta. Usa lo mismo que el posnet Point (261): la clave de acceso cifrada de la cuenta del negocio
-- (payment_terminal_credentials, la lee solo la Edge Function mp-point), payment_terminals para saber qué caja de
-- Mercado Pago (external_id) corresponde a cada caja del sistema, y pos_terminal_orders para cada cobro.
--
-- Cambios:
-- 1) payment_terminals acepta provider 'mp_qr' (terminal_id = external_id de la caja de Mercado Pago).
-- 2) Una caja puede tener un posnet Y un QR a la vez: lo único es por caja Y por tipo.
-- 3) save_payment_terminal (posnet) ya no apaga el QR de esa caja al asignar un posnet.
-- 4) pos_terminal_orders guarda el texto del QR (si la caja se recarga a mitad del cobro, se vuelve a mostrar).

alter table public.payment_terminals drop constraint if exists payment_terminals_provider_check;
alter table public.payment_terminals add constraint payment_terminals_provider_check check (provider in ('mp_point', 'mp_qr'));

drop index if exists public.payment_terminals_one_per_register;
create unique index if not exists payment_terminals_one_per_register_provider on public.payment_terminals (branch_id, register_no, provider) where active;

alter table public.pos_terminal_orders add column if not exists qr_data text;

create or replace function public.save_payment_terminal(p_branch_id uuid, p_register_no integer, p_terminal_id text, p_name text, p_account_id uuid, p_active boolean default true)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_role text;
  v_id uuid;
begin
  select company_id, role into v_company, v_role from public.profiles where id = auth.uid() and active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if v_role not in ('owner', 'admin') then raise exception 'Solo el dueño o un administrador'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company) then raise exception 'Sucursal inválida'; end if;
  if not exists (select 1 from public.treasury_accounts where id = p_account_id and company_id = v_company) then raise exception 'Cuenta inválida'; end if;
  if coalesce(p_active, true) then
    update public.payment_terminals set active = false
    where branch_id = p_branch_id and register_no = p_register_no and active and provider = 'mp_point' and terminal_id <> btrim(p_terminal_id);
  end if;
  insert into public.payment_terminals (company_id, branch_id, register_no, provider, terminal_id, name, account_id, active)
  values (v_company, p_branch_id, p_register_no, 'mp_point', btrim(p_terminal_id), nullif(btrim(coalesce(p_name, '')), ''), p_account_id, coalesce(p_active, true))
  on conflict (company_id, terminal_id) do update set branch_id = excluded.branch_id, register_no = excluded.register_no, name = excluded.name,
    account_id = excluded.account_id, active = excluded.active
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.save_payment_terminal(uuid, integer, text, text, uuid, boolean) from public, anon;
grant execute on function public.save_payment_terminal(uuid, integer, text, text, uuid, boolean) to authenticated;

-- 5) La clave 'qr_mercado_pago' en el panel de plataforma ("Pantallas a pedido"): se agrega a la lista de
--    set_company_feature sobre la definición que tenga cada base (prod y staging pueden diferir).
do $mig$
declare
  v_def text;
begin
  select pg_get_functiondef('public.set_company_feature(uuid, text, boolean)'::regprocedure) into v_def;
  if position('''qr_mercado_pago''' in v_def) = 0 then
    if position('''caja_primer_conteo''' in v_def) = 0 then raise exception '286: set_company_feature no tiene caja_primer_conteo (falta la 281)'; end if;
    v_def := replace(v_def, '''caja_primer_conteo''', '''caja_primer_conteo'', ''qr_mercado_pago''');
    execute v_def;
  end if;
end;
$mig$;

-- 6) Se prende en Carnes Patagonia.
update public.companies set features = (select array(select distinct unnest(coalesce(features, '{}') || array['qr_mercado_pago'])))
where id = '11111111-1111-1111-1111-111111111111';

notify pgrst, 'reload schema';

insert into public.schema_migrations (version) values ('286_qr_mercado_pago') on conflict do nothing;
