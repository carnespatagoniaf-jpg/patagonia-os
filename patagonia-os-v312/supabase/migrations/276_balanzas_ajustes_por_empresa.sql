-- Auditoría del 02/12/2026, tanda 6 (A-07): los ajustes de balanza por cliente pasan del código a la base.
--
-- Hasta ahora la web tenía listas de empresas y sucursales escritas a mano (Carplat, El Abastero, Oliem, Los gringos,
-- Darío): sumar o sacar un cliente obligaba a publicar. Desde ahora son textos en companies.features (la misma columna
-- de las pantallas a pedido, migración 143); qué significa cada uno está en apps/web/src/features/scales/scale-flags.ts.
--
-- Acá se les ponen a los clientes que ya los tenían, para que nada cambie. En una base sin esas empresas (el CI, o
-- staging para las de producción) no hace nada.

create or replace function pg_temp.add_feature(p_company uuid, p_feature text)
returns void
language sql
as $$
  update public.companies set features = array_append(features, p_feature)
  where id = p_company and not (p_feature = any (features));
$$;

-- Producción
select pg_temp.add_feature('a2660765-99a4-4945-84a1-803b8913a71f', 'balanza_systel_piloto');   -- Los gringos
select pg_temp.add_feature('ded6465d-2d7d-43d2-97df-0945e1871dbf', 'balanza_report_peso');     -- Carplat
select pg_temp.add_feature('b3269949-1e03-4509-bc35-2608e6ec4bfc', 'balanza_report_pesos');    -- El Abastero
select pg_temp.add_feature('b3269949-1e03-4509-bc35-2608e6ec4bfc', 'balanza_aura_22@b92aa128-3062-43ea-91f0-97f99469a173'); -- su local
select pg_temp.add_feature('9c810ff0-e945-41d7-9c0c-921626a83694', 'balanza_report_plu5');     -- Oliem
select pg_temp.add_feature('e24262f6-927a-4647-a7aa-c6e92e0d2d57', 'balanza_rpx_escuchar');    -- Darío (Don Raúl)
-- Staging (empresas de prueba)
select pg_temp.add_feature('0295a76b-acc0-4d62-8e6b-9065bd1647ca', 'balanza_systel_piloto');   -- Carnicería Don Julio
select pg_temp.add_feature('8299b743-beb0-48a5-bf9d-5e8300d5c67b', 'balanza_systel_piloto');   -- PRUEBA Balanzas

insert into public.schema_migrations (version) values ('276_balanzas_ajustes_por_empresa') on conflict do nothing;
