#!/usr/bin/env bash
# Nightly PostgreSQL backup. Schedule with cron, e.g.:
#   15 2 * * * DATABASE_URL=... BACKUP_DIR=/var/backups/gym /path/to/scripts/backup.sh
# Keeps the last $KEEP_DAYS days. Copy the directory off-site (S3, another server) as well.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/gym-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump --format=custom --no-owner --dbname="${DATABASE_URL%%\?*}" --file="$file"
find "$BACKUP_DIR" -name 'gym-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "Backup written: $file"
# Restore with: pg_restore --clean --no-owner --dbname=<url> <file>
