#!/usr/bin/env bash
# Copies every row from SOURCE into TARGET: an empty database already migrated to the same
# version (e.g. a freshly deployed staging Supabase). Typical use: seed a local database fast
# (scripts/seed-demo-gyms.mjs), then copy it to a remote one in a single bulk transfer.
#
#   scripts/copy-db-data.sh postgresql://localhost/gym_rw_seed 'postgresql://…supabase…:5432/postgres?sslmode=require'
#
# Refuses unless both have the same migrations and TARGET has no users or gyms. Runs in one
# transaction: any error leaves TARGET unchanged. Not copied: _prisma_migrations (TARGET has its
# own) and platform_settings (job leases and platform choices of TARGET). TARGET's GymPin plans
# (saas_plans, random ids from the migration) are replaced by SOURCE's, which its gyms point to.
set -euo pipefail
src=${1:?usage: copy-db-data.sh SOURCE_URL TARGET_URL}
dst=${2:?usage: copy-db-data.sh SOURCE_URL TARGET_URL}
strip() { printf '%s' "$1" | sed -E 's/[?&]schema=[^&]*//'; }
src=$(strip "$src")
dst=$(strip "$dst")
q() { psql "$1" -v ON_ERROR_STOP=1 -Atqc "$2"; }

migrations="select string_agg(migration_name, ',' order by migration_name) from _prisma_migrations where finished_at is not null"
if [ "$(q "$src" "$migrations")" != "$(q "$dst" "$migrations")" ]; then
  echo "SOURCE and TARGET are not on the same migrations: deploy/migrate both first." >&2
  exit 1
fi
read -r users gyms <<<"$(q "$dst" 'select (select count(*) from users), (select count(*) from tenants)' | tr '|' ' ')"
if [ "$users" != 0 ] || [ "$gyms" != 0 ]; then
  echo "TARGET already has $users users and $gyms gyms: refusing to copy over real data." >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo "==> Dumping SOURCE"
pg_dump --data-only --no-owner --no-privileges \
  --exclude-table-data=_prisma_migrations --exclude-table-data=platform_settings \
  --file="$work/data.sql" "$src"

echo "==> Loading into TARGET (one transaction)"
{
  echo 'SET session_replication_role = replica;' # foreign keys are checked by the source already
  echo 'DELETE FROM saas_plans;'
  cat "$work/data.sql"
} | psql "$dst" -v ON_ERROR_STOP=1 --single-transaction -q -o /dev/null

echo "==> Comparing row counts"
counts() {
  q "$1" "select string_agg(format('%s=%s', table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) c from %I', table_name), false, true, '')))[1]::text), ' ' order by table_name)
          from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'
          and table_name not in ('_prisma_migrations', 'platform_settings')"
}
if [ "$(counts "$src")" = "$(counts "$dst")" ]; then
  echo "Done: every table matches ($(q "$dst" 'select count(*) from tenants') gyms, $(q "$dst" 'select count(*) from members') members)."
else
  echo "!! Row counts differ between SOURCE and TARGET:" >&2
  diff <(counts "$src" | tr ' ' '\n') <(counts "$dst" | tr ' ' '\n') >&2 || true
  exit 1
fi
