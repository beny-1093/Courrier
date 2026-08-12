#!/usr/bin/env bash
# Safe envelope around eviction. Never writes the live DB while Mailspring runs.
# Usage: ./scripts/evict.sh            -- dry run: report what would be evicted (default)
#        ./scripts/evict.sh --apply    -- actually delete oldest body+attachments beyond the cap
# Env: COURRIER_CAP_BYTES (default 4GB), COURRIER_DB, COURRIER_FILES_DIR, COURRIER_BACKUP_DIR
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DB="${COURRIER_DB:-$HOME/Library/Application Support/Mailspring/edgehill.db}"
DB_DIR="$(cd "$(dirname "$DB")" && pwd)"
DB_BASE="$(basename "$DB")"
BACKUP_DIR="${COURRIER_BACKUP_DIR:-$REPO_DIR/.backups}"
mkdir -p "$BACKUP_DIR"

# shellcheck source=lib/mailspring-safety.sh
source "$REPO_DIR/scripts/lib/mailspring-safety.sh"
acquire_db_lock

APPLY=0
case "${1:-}" in
  --apply) APPLY=1 ;;
  "") ;;
  *)
    echo "usage: $0 [--apply]   (no args = dry run)" >&2
    exit 2
    ;;
esac

quit_mailspring
if ! dest="$(backup)"; then
  echo "Backup failed — not evicting." >&2
  relaunch
  exit 1
fi
echo "Backed up -> $dest"

set +e
COURRIER_DB="$DB" COURRIER_EVICT_APPLY="$APPLY" node "$REPO_DIR/scripts/evict.js" "$DB"
STATUS=$?
set -e

if [ "$STATUS" -ne 0 ]; then
  echo "Eviction FAILED — restoring backup"
  restore_latest || echo "WARNING: restore also failed" >&2
  relaunch
  exit 1
fi
relaunch
