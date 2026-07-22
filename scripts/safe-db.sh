#!/usr/bin/env bash
# Safe envelope around the search reindex. Never writes the live DB while Mailspring runs.
# Usage: ./scripts/safe-db.sh reindex | rollback
set -euo pipefail

CMD="${1:-reindex}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DB="${COURRIER_DB:-$HOME/Library/Application Support/Mailspring/edgehill.db}"
DB_DIR="$(cd "$(dirname "$DB")" && pwd)"
DB_BASE="$(basename "$DB")"
BACKUP_DIR="$REPO_DIR/.backups"
mkdir -p "$BACKUP_DIR"

quit_mailspring() {
  [ "${COURRIER_SKIP_QUIT:-}" = "1" ] && return 0
  pkill -x Mailspring 2>/dev/null || true
  pkill -x mailsync 2>/dev/null || true
  sleep 2
}

backup() {
  sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null 2>&1 || true
  local ts dest
  ts="$(date +%Y%m%d-%H%M%S)"
  dest="$BACKUP_DIR/${DB_BASE}-${ts}.tar.gz"
  ( cd "$DB_DIR" && tar -czf "$dest" "$DB_BASE" ${DB_BASE}-wal ${DB_BASE}-shm 2>/dev/null ) \
    || ( cd "$DB_DIR" && tar -czf "$dest" "$DB_BASE" )
  ls -1t "$BACKUP_DIR/${DB_BASE}-"*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f
  echo "$dest"
}

restore_latest() {
  local latest
  latest="$(ls -1t "$BACKUP_DIR/${DB_BASE}-"*.tar.gz 2>/dev/null | head -1)"
  [ -n "$latest" ] || { echo "No backup to restore"; exit 1; }
  ( cd "$DB_DIR" && tar -xzf "$latest" )
  echo "Restored $latest"
}

case "$CMD" in
  reindex)
    quit_mailspring
    dest="$(backup)"; echo "Backed up -> $dest"
    if node "$REPO_DIR/scripts/reindex.js" "$DB"; then
      echo "Reindex OK"
    else
      echo "Reindex FAILED — restoring backup"
      restore_latest
      exit 1
    fi
    [ "${COURRIER_NO_RELAUNCH:-}" = "1" ] || open -a Mailspring 2>/dev/null || true
    ;;
  rollback)
    quit_mailspring
    restore_latest
    ;;
  *)
    echo "usage: $0 {reindex|rollback}"
    exit 2
    ;;
esac
