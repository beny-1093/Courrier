#!/usr/bin/env bash
# Shared quit/backup/restore envelope for scripts that write edgehill.db offline.
# Sourced by safe-db.sh and evict.sh — one audited implementation for both.
# Expects DB, DB_DIR, DB_BASE, BACKUP_DIR to already be set by the caller.

# Mutex between offline DB writers (nightly reindex at 03:00 and evict at
# 03:15 coalesce to the SAME instant when the Mac wakes from overnight sleep —
# launchd fires all missed StartCalendarInterval jobs together at wake).
# mkdir is atomic; a pid file inside lets a crashed holder's lock be stolen.
LOCK_DIR="${COURRIER_LOCK_DIR:-$DB_DIR/.courrier-db.lock}"
LOCK_TIMEOUT="${COURRIER_LOCK_TIMEOUT:-600}"

release_db_lock() {
  if [ -f "$LOCK_DIR/pid" ] && [ "$(cat "$LOCK_DIR/pid" 2>/dev/null)" = "$$" ]; then
    rm -rf "$LOCK_DIR"
  fi
}

acquire_db_lock() {
  local waited=0
  while true; do
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      echo "$$" > "$LOCK_DIR/pid"
      trap release_db_lock EXIT
      return 0
    fi
    local holder
    holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
      echo "Stealing stale DB lock (dead pid $holder)" >&2
      rm -rf "$LOCK_DIR"
      continue
    fi
    if [ "$waited" -ge "$LOCK_TIMEOUT" ]; then
      echo "ABORT: DB lock held by pid ${holder:-unknown} after ${LOCK_TIMEOUT}s — another Courrier job is writing the DB." >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

relaunch() {
  [ "${COURRIER_NO_RELAUNCH:-}" = "1" ] || open -a Mailspring 2>/dev/null || true
}

quit_mailspring() {
  [ "${COURRIER_SKIP_QUIT:-}" = "1" ] && return 0
  pkill -x Mailspring 2>/dev/null || true
  pkill -x mailsync 2>/dev/null || true
  # Bounded wait: verify the native writer actually released the DB before we
  # snapshot/rewrite it. A torn backup or a run racing a live writer is worse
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
