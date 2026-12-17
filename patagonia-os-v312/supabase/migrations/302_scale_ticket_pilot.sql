-- Piloto opt-in por sucursal. El formato viejo queda intacto para poder volver al flujo anterior.
alter table public.branches add column scale_ticket_pilot boolean not null default false;
alter table public.scale_profiles add column ticket_pilot jsonb;

create function public.scale_ticket_pilot_branch(p_branch_id uuid)
returns public.branches language sql stable security definer set search_path = public as $$
  select b.* from public.branches b join public.companies c on c.id = b.company_id
  where b.id = p_branch_id and b.active and c.active
    and b.company_id = public.current_company_id() and public.my_branch_allowed(b.id)
    and not (coalesce(c.features, '{}') && array[
      'sistema_frigorifico','sistema_envasado','sistema_fiambreria','sistema_supermercado','reparto','sin_carniceria'
    ]);
$$;
revoke all on function public.scale_ticket_pilot_branch(uuid) from public, anon, authenticated;

create function public.get_scale_ticket_pilot(p_branch_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('enabled', coalesce(b.scale_ticket_pilot, false), 'profiles', case when b.scale_ticket_pilot then
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', p.scale_key, 'name', coalesce(nullif(p.name,''), p.brand || ' · ' || p.scale_key),
        'brand', p.brand, 'family', p.family, 'model', p.model,
        'pilot', p.ticket_pilot, 'weighed', p.weighed_format, 'unit', p.unit_format,
        'total', p.total_format, 'decimals', p.amount_decimals, 'generics', p.generic_codes,
        'items', coalesce((select jsonb_agg(jsonb_build_object('code', i.code, 'name', i.name, 'saleType', i.sale_type,
          'prices', i.prices, 'eanType', i.ean_type, 'eanConfig', i.ean_config,
          'kind', i.link_kind, 'productId', i.product_id) order by i.code)
          from public.scale_catalog_items i
          where (i.company_id, i.branch_id, i.scale_key) = (p.company_id, p.branch_id, p.scale_key)), '[]'::jsonb)
      ) order by p.scale_key)
      from public.scale_profiles p
      where (p.company_id, p.branch_id) = (b.company_id, b.id) and p.active
    ), '[]'::jsonb) else '[]'::jsonb end)
  from public.scale_ticket_pilot_branch(p_branch_id) b where b.id is not null;
$$;
revoke all on function public.get_scale_ticket_pilot(uuid) from public, anon;
grant execute on function public.get_scale_ticket_pilot(uuid) to authenticated;

create function public.set_scale_ticket_pilot(p_branch_id uuid, p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if (public.scale_ticket_pilot_branch(p_branch_id)).id is null or not exists (
    select 1 from public.profiles where id = auth.uid() and active and role in ('owner', 'admin')
  ) then raise exception 'No podés configurar el piloto para esta sucursal'; end if;
  update public.branches set scale_ticket_pilot = p_enabled where id = p_branch_id;
end;
$$;
revoke all on function public.set_scale_ticket_pilot(uuid, boolean) from public, anon;
grant execute on function public.set_scale_ticket_pilot(uuid, boolean) to authenticated;

-- La muestra queda guardada con esta revisión. Validamos el dígito y los campos impresos también en la RPC.
create function public.scale_ticket_pilot_sample(p_format text, p_kind text, p_decimals int, p_sample jsonb)
returns boolean language plpgsql immutable set search_path = public as $$
declare
  v_code text := p_sample->>'barcode';
  v_sub text;
  v_n int;
  v_sum int := 0;
  v_value numeric;
begin
  if p_format is null or p_format !~ '^[0-9][0-9PCIABST]{11}$' or coalesce(v_code,'') !~ '^[0-9]{13}$' then return false; end if;
  for j in 1..12 loop
    v_sub := substr(p_format,j,1);
    v_n := substr(v_code,j,1)::int;
    if v_sub ~ '^[0-9]$' then
      if v_sub::int <> v_n then return false; end if;
    end if;
    v_sum := v_sum + v_n * (case when j % 2 = 0 then 3 else 1 end);
  end loop;
  if (10 - (v_sum % 10)) % 10 <> substr(v_code,13,1)::int then return false; end if;
  foreach v_sub in array array['P','C','I','A','B','S','T'] loop
    v_n := strpos(p_format,v_sub);
    if v_n = 0 then continue; end if;
    if length(p_format) - length(replace(p_format,v_sub,'')) <> length(substring(p_format from (v_sub || '+'))) then return false; end if;
    v_value := substr(v_code,v_n,length(substring(p_format from (v_sub || '+'))))::numeric;
    if v_sub = 'P' and v_value is distinct from (p_sample->>'plu')::numeric then return false; end if;
    if v_sub = 'C' and not coalesce(
      (case when p_kind = 'weighed' then v_value = round((p_sample->>'quantity')::numeric * 1000)
            else v_value in ((p_sample->>'quantity')::numeric, (p_sample->>'quantity')::numeric * 1000) end),false
    ) then return false; end if;
    if v_sub = 'A' and p_sample->>'articles' is not null and v_value <> (p_sample->>'articles')::numeric then return false; end if;
    if v_sub = 'B' and p_sample->>'scaleNumber' is not null and v_value <> (p_sample->>'scaleNumber')::numeric then return false; end if;
    if v_sub = 'I' and not coalesce(v_value = round((p_sample->>'amount')::numeric * power(10::numeric,p_decimals))
      or (p_decimals = 0 and v_value = trunc((p_sample->>'amount')::numeric)),false) then return false; end if;
  end loop;
  return case when p_kind = 'total' then p_format like '%I%' and p_format not like '%P%'
    else p_format like '%P%' and (p_format like '%C%' or p_format like '%I%') end;
end;
$$;
revoke all on function public.scale_ticket_pilot_sample(text,text,int,jsonb) from public, anon, authenticated;

create function public.publish_scale_ticket_pilot(
  p_branch_id uuid, p_scale_key text, p_revision int, p_settings jsonb, p_items jsonb
) returns int language plpgsql security definer set search_path = public as $$
declare
  b public.branches := public.scale_ticket_pilot_branch(p_branch_id);
  v_old jsonb;
  v_kind text;
  v_format text;
  v_samples jsonb;
  v_sample jsonb;
  v_item jsonb;
  v_decimals int := (p_settings->>'decimals')::int;
  v_kind_decimals int;
  v_links jsonb := '[]';
  v_revision int;
  v_catalog_changed boolean := false;
begin
  if b.id is null or not b.scale_ticket_pilot or not exists (
    select 1 from public.profiles where id = auth.uid() and active and role in ('owner','admin')
  ) then raise exception 'No podés configurar esta balanza'; end if;
  -- Serializa la publicación con la activación/desactivación y otras publicaciones de esta sucursal.
  perform 1 from public.branches where id = b.id and scale_ticket_pilot for share;
  if not found then raise exception 'El piloto ya no está activo'; end if;
  select ticket_pilot into v_old from public.scale_profiles
    where (company_id, branch_id, scale_key) = (b.company_id, b.id, p_scale_key) and active for update;
  if not found then raise exception 'La balanza activa no pertenece a esta sucursal'; end if;
  v_revision := coalesce((v_old->>'revision')::int,0);
  if p_revision is distinct from v_revision then raise exception 'Cambió la configuración; volvé a abrir la balanza'; end if;
  if p_settings is null or v_decimals is null or v_decimals not between 0 and 2
    or coalesce(p_settings->>'totalMode','') not in ('items','charge')
    or coalesce(p_settings->>'weighed', p_settings->>'unit', p_settings->>'total') is null then
    raise exception 'Formato de ticket inválido';
  end if;
  foreach v_kind in array array['weighed','unit','total'] loop
    v_format := p_settings->>v_kind;
    if v_format is null then continue; end if;
    v_kind_decimals := coalesce((p_settings->'amountDecimalsByKind'->>v_kind)::int,v_decimals);
    if v_kind_decimals not between 0 and 2 then raise exception 'Decimales del formato inválidos'; end if;
    v_samples := p_settings->'samples'->v_kind;
    if v_samples is null or jsonb_typeof(v_samples) <> 'array' or jsonb_array_length(v_samples) not between 1 and 12 then
      raise exception 'Faltan muestras del formato %', v_kind;
    end if;
    for v_sample in select value from jsonb_array_elements(v_samples) loop
      if v_kind = 'unit' and strpos(v_format,'C') > 0 and not coalesce(
        (p_settings->>'unitDivisor')::int in (1,1000) and
        substr(v_sample->>'barcode',strpos(v_format,'C'),length(substring(v_format from 'C+')))::numeric =
          (v_sample->>'quantity')::numeric * (p_settings->>'unitDivisor')::int,false
      ) then raise exception 'Las unidades impresas no coinciden con la codificación declarada'; end if;
      if not public.scale_ticket_pilot_sample(v_format,v_kind,v_kind_decimals,v_sample) then raise exception 'La muestra no coincide con %',v_kind; end if;
    end loop;
  end loop;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or
    ((p_settings->>'weighed' is not null or p_settings->>'unit' is not null) and jsonb_array_length(p_items) = 0) then
    raise exception 'Cargá los vínculos de los artículos';
  end if;
  if (select count(distinct value->>'code') from jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) then
    raise exception 'Hay PLUs repetidos';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(v_item->>'kind','') not in ('product','none','libre') or (v_item->>'code')::int not between 1 and 999999 then raise exception 'Vínculo inválido'; end if;
    insert into public.scale_catalog_items (company_id,branch_id,scale_key,code,name,sale_type,prices)
    values (b.company_id,b.id,p_scale_key,(v_item->>'code')::int,left(v_item->>'name',120),v_item->>'saleType',
      array(select jsonb_array_elements_text(v_item->'prices')::numeric))
    on conflict (company_id,branch_id,scale_key,code) do update
      set prices = excluded.prices
      where public.scale_catalog_items.prices is distinct from excluded.prices;
    v_catalog_changed := v_catalog_changed or found;
    v_links := v_links || jsonb_build_object('code',v_item->'code','kind',v_item->'kind','product_id',v_item->'productId');
  end loop;
  if jsonb_array_length(v_links) > 0 then perform public.set_scale_links(b.id,p_scale_key,v_links); end if;
  v_revision := v_revision + 1;
  update public.scale_profiles set ticket_pilot = (p_settings - 'revision' - 'verifiedRevision') ||
    jsonb_build_object('revision',v_revision,'verifiedRevision',v_revision,'verifiedAt',now()), updated_by = auth.uid(), updated_at = now()
    where (company_id,branch_id,scale_key) = (b.company_id,b.id,p_scale_key);
  insert into public.audit_log(company_id,branch_id,user_id,action,entity_type,entity_id,new_data)
    values (b.company_id,b.id,auth.uid(),'scale_ticket_pilot.publish','scale_profile',p_scale_key,
      jsonb_build_object('revision',v_revision,'items',jsonb_array_length(p_items),'changed_catalog_items',v_catalog_changed));
  return v_revision;
end;
$$;
revoke all on function public.publish_scale_ticket_pilot(uuid,text,int,jsonb,jsonb) from public, anon;
grant execute on function public.publish_scale_ticket_pilot(uuid,text,int,jsonb,jsonb) to authenticated;

notify pgrst, 'reload schema';
insert into public.schema_migrations(version) values ('302_scale_ticket_pilot') on conflict do nothing;
