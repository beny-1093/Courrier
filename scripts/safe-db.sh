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

relaunch() {
  [ "${COURRIER_NO_RELAUNCH:-}" = "1" ] || open -a Mailspring 2>/dev/null || true
}

quit_mailspring() {
  [ "${COURRIER_SKIP_QUIT:-}" = "1" ] && return 0
  pkill -x Mailspring 2>/dev/null || true
  pkill -x mailsync 2>/dev/null || true
  # Bounded wait: verify the native writer actually released the DB before we
  # snapshot/rewrite it. A torn backup or a reindex racing a live writer is worse
  # than a skipped run, so abort (leaving Mailspring up) rather than proceed.
  local i
  for i in $(seq 1 20); do
    if ! pgrep -x mailsync >/dev/null 2>&1 && ! pgrep -x Mailspring >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  echo "ABORT: Mailspring/mailsync still running after 10s — refusing to touch the DB." >&2
  exit 1
}

backup() {
  sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null 2>&1 || true
  local ts dest
  ts="$(date +%Y%m%d-%H%M%S)"
  dest="$BACKUP_DIR/${DB_BASE}-${ts}.tar.gz"
  ( cd "$DB_DIR" && tar -czf "$dest" "$DB_BASE" ${DB_BASE}-wal ${DB_BASE}-shm 2>/dev/null ) \
    || ( cd "$DB_DIR" && tar -czf "$dest" "$DB_BASE" )
  if [ ! -f "$dest" ]; then
    echo "backup failed: $dest was not created" >&2
    return 1
  fi
  # Keep the 3 most recent backups. '|| true' so a zero-match glob under
  # 'set -o pipefail' can't kill the script.
  ls -1t "$BACKUP_DIR/${DB_BASE}-"*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f || true
  echo "$dest"
}

restore_latest() {
  local latest
  # '|| true' so a zero-match glob under pipefail doesn't abort before the guard
  # below (which is the whole point of a "no backup" message).
  latest="$(ls -1t "$BACKUP_DIR/${DB_BASE}-"*.tar.gz 2>/dev/null | head -1 || true)"
  if [ -z "$latest" ]; then
    echo "No backup to restore"
    return 1
  fi
  ( cd "$DB_DIR" && tar -xzf "$latest" )
  echo "Restored $latest"
}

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
