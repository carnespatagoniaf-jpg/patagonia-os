#!/usr/bin/env bash
# Corre TODAS las migraciones (001 en adelante) en un Postgres VACÍO y después
# las pruebas SQL de tests/sql. Nunca se conecta a staging ni a producción:
# exige una base local llamada como en PGDATABASE y se niega si el host no es local.
#
# Uso (CI o local):  PGHOST=localhost PGUSER=postgres PGDATABASE=patagonia_ci bash scripts/ci/check-migrations.sh
set -euo pipefail

cd "$(dirname "$0")/../.."

case "${PGHOST:-localhost}" in
  localhost|127.0.0.1|/tmp|/var/run/postgresql) ;;
  *) echo "Se niega: PGHOST=${PGHOST} no es local. Este script es solo para una base de prueba vacía." >&2; exit 1 ;;
esac
DB="${PGDATABASE:-patagonia_ci}"
export PGDATABASE="$DB"

# Base nueva cada vez (es una base de prueba local).
psql -X -q -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists \"$DB\"" -c "create database \"$DB\""
psql -X -q -v ON_ERROR_STOP=1 -c "alter database \"$DB\" set search_path = public, extensions"
psql -X -q -v ON_ERROR_STOP=1 -f scripts/ci/supabase-stub.sql

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK:?}"' EXIT
cp supabase/migrations/[0-9]*.sql "$WORK/"
rm -f "${WORK:?}"/*.rollback.sql

# 103 en el repo tiene "as $" / "$;" en confirm_bank_matches (en producción la
# función existe: se arregló al aplicarla). Se corrige solo en la copia de prueba.
sed -i 's/^as \$$/as $$/; s/^\$;$/$$;/' "$WORK/103_bank_reconciliation.sql"

# Números repetidos = dos migraciones distintas con el mismo número: no se aplican en orden seguro.
# 145 es histórico (145_customer_charge_adjustment y 145_period_result_report, las dos ya
# aplicadas en producción en orden alfabético): no se renombra, solo se acepta esa.
# 276 igual (03/12/2026): 276_agenda_demos y 276_balanzas_ajustes_por_empresa salieron el mismo día desde dos ramas,
# las dos ya aplicadas en producción y sin relación entre sí.
KNOWN_DUPS="145 276"
dups="$(ls "$WORK" | cut -d_ -f1 | sort | uniq -d | grep -vxF -f <(tr ' ' '\n' <<<"$KNOWN_DUPS") || true)"
if [ -n "$dups" ]; then
  echo "Hay números de migración repetidos: $dups" >&2
  exit 1
fi

count=0
for f in $(ls "$WORK" | sort); do
  if ! out="$(psql -X -q -v ON_ERROR_STOP=1 -f "$WORK/$f" 2>&1 >/dev/null)"; then
    echo "FALLÓ la migración $f:" >&2
    echo "$out" | grep -v NOTICE >&2
    exit 1
  fi
  count=$((count + 1))
done
echo "Migraciones aplicadas desde cero: $count"

# Reglas que ya se olvidaron varias veces (auditoría 02/12/2026, C-01 y C-02): se controlan solas.
sin_candado="$(psql -X -At -v ON_ERROR_STOP=1 -c "
  select string_agg(c.relname, ', ') from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and c.relname not in ('page_usage', 'help_chat_usage', 'help_chat_unanswered', 'invoice_reader_usage', 'audit_log', 'schema_migrations')
    and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'zz_accountant_readonly')")"
if [ -n "$sin_candado" ]; then
  echo "Tablas sin el trigger zz_accountant_readonly (el Contador podría escribir): $sin_candado" >&2
  echo "Agregalo en la migración que crea la tabla (ver 155_accounting.sql)." >&2
  exit 1
fi
reglas_lentas="$(psql -X -At -v ON_ERROR_STOP=1 -c "
  select string_agg(tablename || '.' || policyname, ', ') from pg_policies
  where schemaname = 'public'
    and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ '(?<!SELECT )(?<!\.)(public\.)?current_company_id\(\)|(?<!SELECT )auth\.uid\(\)'")"
if [ -n "$reglas_lentas" ]; then
  echo "Reglas de acceso con current_company_id() o auth.uid() sueltos (se calculan fila por fila): $reglas_lentas" >&2
  echo "Escribilas como (select public.current_company_id()) y (select auth.uid())." >&2
  exit 1
fi
parches="$(ls supabase/migrations/[0-9]*.sql | awk -F/ '{ if ($NF >= "271") print }' | xargs grep -l "pg_get_functiondef" || true)"
if [ -n "$parches" ]; then
  echo "Migraciones nuevas que parchean funciones con pg_get_functiondef: $parches" >&2
  echo "Redefiní la función completa (create or replace function ...)." >&2
  exit 1
fi

for t in $(ls tests/sql/*.sql 2>/dev/null | sort); do
  if ! out="$(psql -X -q -v ON_ERROR_STOP=1 -f "$t" 2>&1)"; then
    echo "FALLÓ la prueba $t:" >&2
    echo "$out" | grep -v "^NOTICE" >&2
    exit 1
  fi
  echo "ok $t"
done
