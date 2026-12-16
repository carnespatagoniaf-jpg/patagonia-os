-- Intención fiscal de Mostrador para el sistema comercial de carnicerías.
create table public.pos_fiscal_tasks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  sale_id uuid not null references public.pos_sales(id),
  kind text not null default 'factura' check (kind = 'factura'),
  customer_tax_condition text not null,
  customer_doc text not null,
  customer_name text not null,
  created_by uuid not null references auth.users(id),
  status text not null default 'pendiente' check (status in ('pendiente','procesando','factura_pendiente','autorizada','rechazada')),
  invoice_id uuid references public.invoices(id),
  error_message text,
  attempts int not null default 0,
  claimed_at timestamptz,
  claim_token uuid,
  next_attempt_at timestamptz not null default now(),
  revision_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, sale_id, kind)
);
create index pos_fiscal_tasks_work_idx on public.pos_fiscal_tasks (next_attempt_at, created_at)
  where status in ('pendiente','procesando','factura_pendiente');
alter table public.pos_fiscal_tasks enable row level security;
create policy pos_fiscal_tasks_company_read on public.pos_fiscal_tasks for select
  using (company_id = (select public.current_company_id()));
grant select on public.pos_fiscal_tasks to authenticated;
create trigger zz_accountant_readonly before insert or update or delete on public.pos_fiscal_tasks
  for each statement execute function public.accountant_readonly_guard();

create function public.pos_fiscal_is_butcher(p_company_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select exists (
    select 1 from public.companies c where c.id=p_company_id and c.active=true
      and not (coalesce(c.features,'{}') && array[
        'sistema_frigorifico','sistema_envasado','sistema_fiambreria',
        'sistema_supermercado','reparto','sin_carniceria'
      ])
  );
$$;
revoke all on function public.pos_fiscal_is_butcher(uuid) from public, anon, authenticated;

-- La llamada a la venta y la inserción de la tarea comparten una transacción.
-- Las RPC antiguas siguen sin crear tareas para sus consumidores existentes.
create function public.create_pos_sale_with_fiscal(
  p_branch_id uuid, p_items jsonb, p_payments jsonb, p_pos_shift_id uuid,
  p_discount_amount numeric, p_surcharge_amount numeric, p_idempotency_key uuid,
  p_fiscal_intent jsonb, p_scale_key text default null, p_papers jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_company uuid;
  v_result jsonb;
  v_sale uuid;
begin
  select p.company_id into v_company
  from public.profiles p join public.companies c on c.id = p.company_id
  where p.id = auth.uid() and p.active = true;
  if v_company is null then raise exception 'Perfil inválido'; end if;
  if not public.pos_fiscal_is_butcher(v_company) then
    raise exception 'Esta tarea fiscal solo corresponde a carnicerías';
  end if;
  if p_idempotency_key is null or p_fiscal_intent is null or coalesce(p_fiscal_intent->>'wanted','') <> 'true' then
    raise exception 'Falta la intención fiscal de la venta';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_company::text || ':' || p_idempotency_key::text,0));
  -- La venta se confirma aunque el procesador fiscal rechace luego los datos.
  if p_scale_key is null then
    v_result := public.create_pos_sale(p_branch_id,p_items,p_payments,p_pos_shift_id,p_discount_amount,p_surcharge_amount,p_idempotency_key);
  else
    v_result := public.create_pos_scale_sale(p_branch_id,p_items,p_payments,p_pos_shift_id,p_discount_amount,p_surcharge_amount,p_idempotency_key,p_scale_key,p_papers);
  end if;
  v_sale := (v_result->>'sale_id')::uuid;
  insert into public.pos_fiscal_tasks(company_id,sale_id,customer_tax_condition,customer_doc,customer_name,created_by)
  values (v_company,v_sale,coalesce(p_fiscal_intent->>'customerCondition',''),coalesce(p_fiscal_intent->>'doc',''),coalesce(p_fiscal_intent->>'name',''),auth.uid())
  on conflict (company_id,sale_id,kind) do nothing;
  return v_result;
end;
$$;
revoke all on function public.create_pos_sale_with_fiscal(uuid,jsonb,jsonb,uuid,numeric,numeric,uuid,jsonb,text,jsonb) from public, anon;
grant execute on function public.create_pos_sale_with_fiscal(uuid,jsonb,jsonb,uuid,numeric,numeric,uuid,jsonb,text,jsonb) to authenticated;

-- Solo el trabajador con service_role toma tareas. El lease permite retomar caídas.
create function public.claim_pos_fiscal_tasks(p_limit int default 10)
returns setof public.pos_fiscal_tasks language plpgsql security definer set search_path = public as $$
begin
  if auth.role() <> 'service_role' then raise exception 'Solo el trabajador fiscal'; end if;
  return query
  with candidates as (
    select t.id from public.pos_fiscal_tasks t
    where (t.status in ('pendiente','factura_pendiente') or
      (t.status = 'procesando' and t.claimed_at < now() - interval '5 minutes'))
      and t.next_attempt_at <= now()
      and public.pos_fiscal_is_butcher(t.company_id)
    order by t.created_at limit least(greatest(p_limit,1),20) for update of t skip locked
  )
  update public.pos_fiscal_tasks t set status='procesando', claimed_at=now(), claim_token=gen_random_uuid(),
    attempts=t.attempts+1, updated_at=now()
  from candidates where t.id=candidates.id returning t.*;
end;
$$;
revoke all on function public.claim_pos_fiscal_tasks(int) from public, anon, authenticated;
grant execute on function public.claim_pos_fiscal_tasks(int) to service_role;

-- Reutiliza request_invoice y sus validaciones. La búsqueda por venta evita crear otra factura
-- cuando se perdió la respuesta de la solicitud original.
create function public.ensure_pos_fiscal_invoice(p_task_id uuid, p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_task public.pos_fiscal_tasks%rowtype;
  v_invoice public.invoices%rowtype;
  v_result jsonb;
  v_old_sub text;
  v_old_claims text;
begin
  if auth.role() <> 'service_role' then raise exception 'Solo el trabajador fiscal'; end if;
  select * into v_task from public.pos_fiscal_tasks where id=p_task_id and claim_token=p_token and status='procesando' for update;
  if not found then raise exception 'Tarea no tomada'; end if;
  if not public.pos_fiscal_is_butcher(v_task.company_id) then
    update public.pos_fiscal_tasks set status='rechazada',error_message='La empresa ya no usa el sistema de carnicerías',
      claim_token=null,claimed_at=null,updated_at=now() where id=p_task_id;
    return jsonb_build_object('status','rechazada','message','La empresa ya no usa el sistema de carnicerías');
  end if;
  select * into v_invoice from public.invoices where pos_sale_id=v_task.sale_id and company_id=v_task.company_id
    and kind='factura' and status <> 'rechazada' order by created_at desc limit 1;
  if v_invoice.id is not null then
    update public.pos_fiscal_tasks set invoice_id=v_invoice.id,
      updated_at=now() where id=p_task_id;
    return jsonb_build_object('invoice_id',v_invoice.id,'status',v_invoice.status);
  end if;
  select * into v_invoice from public.invoices where pos_sale_id=v_task.sale_id and company_id=v_task.company_id
    and kind='factura' and status='rechazada' and created_at >= v_task.revision_at
    order by created_at desc limit 1;
  if v_invoice.id is not null then
    update public.pos_fiscal_tasks set invoice_id=v_invoice.id,status='rechazada',error_message=v_invoice.error_message,
      claim_token=null,claimed_at=null,updated_at=now() where id=p_task_id;
    return jsonb_build_object('status','rechazada','message',v_invoice.error_message);
  end if;
  v_old_sub := current_setting('request.jwt.claim.sub',true);
  v_old_claims := current_setting('request.jwt.claims',true);
  perform set_config('request.jwt.claim.sub',v_task.created_by::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_task.created_by,'role','service_role')::text,true);
  begin
    v_result := public.request_invoice(v_task.sale_id,v_task.customer_tax_condition,v_task.customer_doc,v_task.customer_name);
  exception when others then
    perform set_config('request.jwt.claim.sub',coalesce(v_old_sub,''),true);
    perform set_config('request.jwt.claims',coalesce(v_old_claims,''),true);
    select * into v_invoice from public.invoices where pos_sale_id=v_task.sale_id and company_id=v_task.company_id
      and kind='factura' and status<>'rechazada' order by created_at desc limit 1;
    if v_invoice.id is not null then
      update public.pos_fiscal_tasks set invoice_id=v_invoice.id,updated_at=now() where id=p_task_id;
      return jsonb_build_object('invoice_id',v_invoice.id,'status',v_invoice.status);
    end if;
    update public.pos_fiscal_tasks set status='rechazada', error_message=sqlerrm, claim_token=null, claimed_at=null,
      updated_at=now() where id=p_task_id;
    return jsonb_build_object('status','rechazada','message',sqlerrm);
  end;
  perform set_config('request.jwt.claim.sub',coalesce(v_old_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(v_old_claims,''),true);
  update public.pos_fiscal_tasks set invoice_id=(v_result->>'invoice_id')::uuid, updated_at=now() where id=p_task_id;
  return jsonb_build_object('invoice_id',v_result->>'invoice_id','status','pendiente');
end;
$$;
revoke all on function public.ensure_pos_fiscal_invoice(uuid,uuid) from public, anon, authenticated;
grant execute on function public.ensure_pos_fiscal_invoice(uuid,uuid) to service_role;

create function public.finish_pos_fiscal_task(p_task_id uuid,p_token uuid,p_status text,p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.role() <> 'service_role' then raise exception 'Solo el trabajador fiscal'; end if;
  if p_status not in ('factura_pendiente','autorizada','rechazada') then raise exception 'Estado inválido'; end if;
  update public.pos_fiscal_tasks set status=p_status,error_message=p_error,claim_token=null,claimed_at=null,
    next_attempt_at=case when p_status='factura_pendiente' then now()+interval '2 minutes' else now() end,
    updated_at=now() where id=p_task_id and claim_token=p_token and status='procesando';
  if not found then raise exception 'Tarea no tomada'; end if;
end;
$$;
revoke all on function public.finish_pos_fiscal_task(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.finish_pos_fiscal_task(uuid,uuid,text,text) to service_role;

-- Corrección explícita: nunca se reintenta un rechazo sin cambiar los datos.
create function public.correct_pos_fiscal_task(p_task_id uuid,p_condition text,p_doc text,p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare v_task public.pos_fiscal_tasks%rowtype;
begin
  perform public.require_role(array['owner','admin']);
  select * into v_task from public.pos_fiscal_tasks where id=p_task_id and company_id=public.current_company_id() for update;
  if not found or v_task.status <> 'rechazada' then raise exception 'La tarea no está rechazada'; end if;
  if not public.pos_fiscal_is_butcher(v_task.company_id) then raise exception 'Solo disponible para carnicerías'; end if;
  if exists(select 1 from public.invoices where pos_sale_id=v_task.sale_id and kind='factura' and status <> 'rechazada') then
    raise exception 'La venta ya tiene una factura activa';
  end if;
  update public.pos_fiscal_tasks set customer_tax_condition=p_condition,customer_doc=p_doc,customer_name=p_name,
    status='pendiente',error_message=null,invoice_id=null,next_attempt_at=now(),revision_at=now(),updated_at=now() where id=p_task_id;
end;
$$;
revoke all on function public.correct_pos_fiscal_task(uuid,text,text,text) from public, anon;
grant execute on function public.correct_pos_fiscal_task(uuid,text,text,text) to authenticated;

create function public.resume_pos_fiscal_task(p_task_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_task public.pos_fiscal_tasks%rowtype; v_invoice public.invoices%rowtype; v_result jsonb;
begin
  perform public.require_role(array['owner','admin']);
  select * into v_task from public.pos_fiscal_tasks where id=p_task_id and company_id=public.current_company_id() for update;
  if not found then raise exception 'Tarea fiscal inexistente'; end if;
  if not public.pos_fiscal_is_butcher(v_task.company_id) then raise exception 'Solo disponible para carnicerías'; end if;
  if v_task.status='rechazada' then raise exception 'Corregí los datos antes de reintentar'; end if;
  select * into v_invoice from public.invoices where pos_sale_id=v_task.sale_id and company_id=v_task.company_id
    and kind='factura' and status<>'rechazada' order by created_at desc limit 1;
  if v_invoice.id is not null then
    update public.pos_fiscal_tasks set invoice_id=v_invoice.id,
      status=case when v_invoice.status='autorizada' then 'autorizada' else 'factura_pendiente' end,
      error_message=null,claim_token=null,claimed_at=null,updated_at=now() where id=p_task_id;
    return jsonb_build_object('invoice_id',v_invoice.id,'status',v_invoice.status);
  end if;
  if v_task.status='procesando' and v_task.claimed_at > now()-interval '5 minutes' then
    return jsonb_build_object('status','procesando');
  end if;
  begin
    v_result := public.request_invoice(v_task.sale_id,v_task.customer_tax_condition,v_task.customer_doc,v_task.customer_name);
  exception when others then
    select * into v_invoice from public.invoices where pos_sale_id=v_task.sale_id and company_id=v_task.company_id
      and kind='factura' and status<>'rechazada' order by created_at desc limit 1;
    if v_invoice.id is null then raise; end if;
    v_result := jsonb_build_object('invoice_id',v_invoice.id);
  end;
  update public.pos_fiscal_tasks set invoice_id=(v_result->>'invoice_id')::uuid,status='factura_pendiente',
    error_message=null,claim_token=null,claimed_at=null,updated_at=now() where id=p_task_id;
  return jsonb_build_object('invoice_id',v_result->>'invoice_id','status','pendiente');
end;
$$;
revoke all on function public.resume_pos_fiscal_task(uuid) from public, anon;
grant execute on function public.resume_pos_fiscal_task(uuid) to authenticated;

-- Búsqueda paginada en el servidor: sin ventana de siete días ni tope de 200.
create function public.list_uninvoiced_pos_sales(p_branch_id uuid,p_amount text default '',p_offset int default 0,p_limit int default 20)
returns table(id uuid,total numeric,created_at timestamptz) language plpgsql security definer set search_path=public as $$
declare v_company uuid := public.current_company_id();
begin
  if v_company is null or not public.pos_fiscal_is_butcher(v_company) then
    raise exception 'Solo disponible para carnicerías';
  end if;
  if not exists(select 1 from public.branches where branches.id=p_branch_id and company_id=v_company) then raise exception 'Sucursal inválida'; end if;
  return query select s.id,s.total,s.created_at from public.pos_sales s
    where s.company_id=v_company and s.branch_id=p_branch_id and s.voided_at is null
      and not exists(select 1 from public.invoices i where i.pos_sale_id=s.id and i.kind='factura' and i.status<>'rechazada')
      and not exists(select 1 from public.pos_fiscal_tasks t where t.sale_id=s.id)
      and (p_amount='' or round(s.total)::text like '%' || regexp_replace(p_amount,'[^0-9]','','g') || '%')
    order by s.created_at desc,s.id desc offset greatest(p_offset,0) limit least(greatest(p_limit,1),100);
end;
$$;
revoke all on function public.list_uninvoiced_pos_sales(uuid,text,int,int) from public, anon;
grant execute on function public.list_uninvoiced_pos_sales(uuid,text,int,int) to authenticated;

-- Configuración del cron: solo service_role puede leer el token. La URL se carga
-- tras desplegar la función en el proyecto correspondiente.
create table public.pos_fiscal_schedule (
  id int primary key default 1 check (id=1),
  url text,
  token text not null default replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),
  last_run_at timestamptz,
  last_result jsonb
);
insert into public.pos_fiscal_schedule(id) values (1);
alter table public.pos_fiscal_schedule enable row level security;
create trigger zz_accountant_readonly before insert or update or delete on public.pos_fiscal_schedule
  for each statement execute function public.accountant_readonly_guard();
create function public.pos_fiscal_tick() returns void language plpgsql security definer set search_path=public as $$
declare v record;
begin
  select url,token into v from public.pos_fiscal_schedule where id=1;
  if v.url is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return; end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 120000)'
    using v.url, '{"action":"process_pos_fiscal_tasks"}'::jsonb,
      jsonb_build_object('Content-Type','application/json','x-pos-fiscal-worker-token',v.token);
end;
$$;
revoke all on function public.pos_fiscal_tick() from public, anon, authenticated;
do $$
begin
  if exists(select 1 from pg_available_extensions where name='pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
  if exists(select 1 from pg_available_extensions where name='pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('pos-fiscal-cada-dos-minutos','*/2 * * * *','select public.pos_fiscal_tick()');
  end if;
end $$;

notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('301_pos_fiscal_tasks') on conflict do nothing;
