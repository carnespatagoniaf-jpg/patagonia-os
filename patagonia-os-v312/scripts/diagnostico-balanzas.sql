-- Diagnóstico de balanzas por sucursal (SOLO LECTURA: no cambia nada). Balanzas v2, 11/12/2026.
--
-- Para cada sucursal con balanza registrada o formato guardado, cómo lee hoy Mostrador sus etiquetas:
--   systel_perfil  = Systel registrada con sus formatos leídos (scale_profiles con códigos): Mostrador lee cada
--                    etiqueta con el formato de ESA balanza (profile.ts). El formato de la sucursal es solo respaldo.
--   formato_local  = sin balanza que lea sola: se usa el formato guardado de la sucursal (branch_scale_configs).
--   sin_formato    = ni balanza leída ni formato guardado: antes se cobraba con el de fábrica de Kretz sin avisar
--                    (Don Roque 09/12); con Balanzas v2 la primera etiqueta pregunta y se guarda.
-- Avisos:
--   peso_sin_dividir     = formato con peso y divisor 1 (1,300 kg se leería 1.300 kg). Respaldo dormido si hay perfil Systel.
--   dos_marcas           = Kretz y Systel en la misma sucursal: sus etiquetas empiezan igual ("20"); Balanzas v2 le da
--                          a cada una su propio inicio.
--   systel_sin_leer      = Systel registrada que nunca se pudo leer (sin formatos): no lee sola.
--   peso_4_cifras        = formato de 4 cifras de peso (hasta 9,999 kg) con balanzas que imprimen 6.
-- Uso: python scripts/... o el editor SQL de Supabase. Escribe nada.
with b as (
  select br.id branch_id, br.company_id, c.name empresa, br.name sucursal,
         sc.prefix_length, sc.plu_length, sc.weight_length, sc.weight_divisor, sc.payload_type
  from branches br join companies c on c.id = br.company_id
  left join branch_scale_configs sc on sc.branch_id = br.id
),
p as (
  select sp.branch_id,
         count(*) filter (where sp.active) activas,
         count(*) filter (where sp.active and sp.brand = 'systel') systel,
         count(*) filter (where sp.active and sp.brand = 'kretz') kretz,
         count(*) filter (where sp.active and sp.brand = 'systel'
           and (sp.weighed_format is not null or sp.unit_format is not null
                or exists (select 1 from scale_catalog_items ci where ci.branch_id = sp.branch_id and ci.scale_key = sp.scale_key and ci.ean_config is not null))) systel_leidas,
         bool_or(sp.active and sp.brand = 'systel' and sp.weighed_format is null and sp.unit_format is null
           and not exists (select 1 from scale_catalog_items ci where ci.branch_id = sp.branch_id and ci.scale_key = sp.scale_key)) systel_sin_leer,
         string_agg(distinct sp.weighed_format, ' / ') filter (where sp.active) formatos,
         bool_or(sp.active and (sp.weighed_format ~ 'C{6}' or exists (select 1 from scale_catalog_items ci where ci.branch_id = sp.branch_id and ci.scale_key = sp.scale_key and ci.ean_config ~ 'C{6}'))) imprime_6_cifras
  from scale_profiles sp group by sp.branch_id
)
select b.empresa, b.sucursal,
       case when coalesce(p.systel_leidas, 0) > 0 then 'systel_perfil'
            when b.prefix_length is not null then 'formato_local'
            else 'sin_formato' end como_lee,
       case when b.prefix_length is null then null
            else b.prefix_length || '-' || b.plu_length || '-' || b.weight_length || ' ' || b.payload_type || ' /' || b.weight_divisor end formato_local,
       coalesce(p.kretz, 0) kretz, coalesce(p.systel, 0) systel, p.formatos formatos_systel,
       array_remove(array[
         case when b.payload_type = 'weight' and b.weight_divisor = 1 then 'peso_sin_dividir' end,
         case when coalesce(p.kretz, 0) > 0 and coalesce(p.systel, 0) > 0 then 'dos_marcas' end,
         case when p.systel_sin_leer then 'systel_sin_leer' end,
         case when b.payload_type = 'weight' and b.weight_length = 4 and p.imprime_6_cifras then 'peso_4_cifras' end
       ], null) avisos
from b left join p on p.branch_id = b.branch_id
where b.prefix_length is not null or coalesce(p.activas, 0) > 0
order by como_lee desc, b.empresa, b.sucursal;
