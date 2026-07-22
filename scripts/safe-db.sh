#!/usr/bin/env bash
# Safe envelope around the search reindex. Never writes the live DB while Mailspring runs.
# Usage: ./scripts/safe-db.sh reindex | rollback
set -euo pipefail

CMD="${1:-reindex}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DB="${COURRIER_DB:-$HOME/Library/Application Support/Mailspring/edgehill.db}"
DB_DIR="$(cd "$(dirname "$DB")" && pwd)"
DB_BASE="$(basename "$DB")"
BACKUP_DIR="${COURRIER_BACKUP_DIR:-$REPO_DIR/.backups}"
mkdir -p "$BACKUP_DIR"

# shellcheck source=lib/mailspring-safety.sh
source "$REPO_DIR/scripts/lib/mailspring-safety.sh"
acquire_db_lock

case "$CMD" in
  backup)
    quit_mailspring
    if ! dest="$(backup)"; then
      echo "Backup failed" >&2
      relaunch
      exit 1
    fi
    echo "Backed up -> $dest"
    ;;
  reindex)
    quit_mailspring
    if ! dest="$(backup)"; then
      echo "Backup failed — not reindexing." >&2
      relaunch
      exit 1
    fi
    echo "Backed up -> $dest"
    if node "$REPO_DIR/scripts/reindex.js" "$DB"; then
      echo "Reindex OK"
    else
      echo "Reindex FAILED — restoring backup"
      restore_latest || echo "WARNING: restore also failed" >&2
      relaunch
      exit 1
    fi
    relaunch
    ;;
  rollback)
    quit_mailspring
    if restore_latest; then
      relaunch
    else
      relaunch
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 {backup|reindex|rollback}"
    exit 2
    ;;
esac
