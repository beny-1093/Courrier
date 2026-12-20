#!/usr/bin/env bash
# Emergency rescue: restore /Applications/Mailspring.app from a backup.
#
# Usage:
#   ./scripts/rollback.sh                  # restore most recent patched backup (DEFAULT)
#   ./scripts/rollback.sh --list           # list available backups + current install
#   ./scripts/rollback.sh --backup <file>  # restore a specific backup (full path or basename)
#   ./scripts/rollback.sh --vanilla        # install current upstream version (no patches)
#                                          #   — works for sending mail; Pro features will be gated
#
# When patches break after an upstream update and you need to send mail NOW:
#   1. Default rollback gets you back to the last working patched bundle.
#   2. --vanilla downloads a fresh upstream copy if no backup exists.
#
# After rollback, the auto-reapply daemon will detect the version downgrade as a
# state change and try to re-patch on its next tick. If patches still don't work,
# it'll log the failure (POLICY=notify-only) but won't touch the rolled-back app.

set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
# Same variable upgrade.sh reads, so the two always agree on where app backups
# live. Distinct from COURRIER_BACKUP_DIR, which points the nightly DB jobs at
# the runtime mirror.
BACKUP_DIR="${COURRIER_APP_BACKUP_DIR:-$REPO/.backups}"
# shellcheck source=lib/app-backups.sh
source "$REPO/scripts/lib/app-backups.sh"

cmd_list() {
  echo "==> Current install:"
  if [ -d /Applications/Mailspring.app ]; then
    local v p
    v=$(cd "$REPO" && node -e "
      const a=require('@electron/asar');
      try { console.log(JSON.parse(a.extractFile('/Applications/Mailspring.app/Contents/Resources/app.asar','package.json')).version); }
      catch (e) { console.log('?'); }
    " 2>/dev/null || echo "?")
    p=$(cd "$REPO" && node -e "
      const a=require('@electron/asar');
      try {
        const f=a.extractFile('/Applications/Mailspring.app/Contents/Resources/app.asar','src/flux/stores/identity-store.js').toString();
        process.stdout.write(/hasProFeatures\(\)\s*\{\s*return true;/.test(f) ? 'patched' : 'vanilla');
      } catch (e) { process.stdout.write('?'); }
    " 2>/dev/null || echo "?")
    echo "    /Applications/Mailspring.app  →  $v ($p)"
  else
    echo "    /Applications/Mailspring.app  →  not installed"
  fi
  echo
  echo "==> Available backups (most recent first):"
  local found=0 f tag
  while IFS= read -r -d '' f; do
    found=1
    # Flag the ones upgrade.sh will never prune, so that in an emergency it is
    # obvious which file is the un-branding restore point.
    if is_prunable_app_backup "$f"; then tag=""; else tag="  [kept — never pruned]"; fi
    echo "    $f  ($(ls -lh "$f" | awk '{print $5}'))$tag"
  done < <(list_app_backups_newest_first)
  if [ "$found" -eq 0 ]; then
    echo "    (none — next upgrade.sh run will create one)"
  fi
  echo
  echo "==> Usage:"
  echo "    $0                  # restore most recent"
  echo "    $0 --backup <file>  # restore specific file"
  echo "    $0 --vanilla        # download + install current upstream (unpatched)"
}

cmd_restore_backup() {
  local target="$1"
  # Allow basename or full path
  if [ ! -f "$target" ]; then
    target="$BACKUP_DIR/$target"
  fi
  if [ ! -f "$target" ]; then
    echo "ERROR: backup not found: $target" >&2
    echo "       Run: $0 --list" >&2
    exit 1
  fi
  echo "==> Restoring from: $(basename "$target")"
  echo "    size: $(ls -lh "$target" | awk '{print $5}')"
  if [ "${COURRIER_ROLLBACK_DRY_RUN:-}" = "1" ]; then
    echo "DRY RUN: would restore $target to /Applications/Mailspring.app"
    return 0
  fi
  pkill -x Mailspring 2>/dev/null || true
  pkill -x mailsync 2>/dev/null || true
  sleep 1
  rm -rf /Applications/Mailspring.app
  tar -xzf "$target" -C /Applications
  xattr -dr com.apple.quarantine /Applications/Mailspring.app 2>/dev/null || true
  echo "==> Restored. Launch: open /Applications/Mailspring.app"
}

cmd_restore_latest() {
  local latest=""
  # First record only; stays empty when there are no backups, which is what the
  # guard below is for.
  while IFS= read -r -d '' latest; do break; done < <(list_app_backups_newest_first)
  if [ -z "$latest" ]; then
    echo "ERROR: no backups exist in $BACKUP_DIR" >&2
    echo "       Either run an upgrade first (which creates a backup), or use --vanilla:" >&2
    echo "         $0 --vanilla" >&2
    exit 1
  fi
  cmd_restore_backup "$latest"
}

cmd_vanilla() {
  echo "==> Vanilla rollback: download current upstream Mailspring (no patches)."
  echo "    Pro features will be gated, but send/receive works normally."
  local ver url
  ver=$(curl -sL https://api.github.com/repos/Foundry376/Mailspring/releases/latest | grep '"tag_name"' | head -1 | sed -E 's/.*"([^"]+)",?/\1/')
  if [ -z "$ver" ]; then
    echo "ERROR: could not fetch latest upstream version (network?)" >&2
    exit 1
  fi
  url="https://github.com/Foundry376/Mailspring/releases/download/$ver/Mailspring-AppleSilicon.zip"
  echo "==> version: $ver"
  echo "==> url:     $url"

  local work
  work="$REPO/.work-vanilla-$ver"
  rm -rf "$work" && mkdir -p "$work" && cd "$work"
  curl -fL -o app.zip "$url"
  unzip -q app.zip
  [ -d Mailspring.app ] || { echo "ERROR: extraction failed" >&2; exit 1; }

  # Snapshot current before clobbering (so user can recover)
  if [ -d /Applications/Mailspring.app ]; then
    local ts="$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$BACKUP_DIR"
    local snap="$BACKUP_DIR/Mailspring.app-pre-vanilla-${ts}.tar.gz"
    echo "==> snapshotting current install → $(basename "$snap")"
    tar -czf "$snap" -C /Applications Mailspring.app
  fi

  pkill -x Mailspring 2>/dev/null || true
  pkill -x mailsync 2>/dev/null || true
  sleep 1
  rm -rf /Applications/Mailspring.app
  cp -R Mailspring.app /Applications/Mailspring.app
  xattr -dr com.apple.quarantine /Applications/Mailspring.app 2>/dev/null || true
  echo "==> Vanilla $ver installed. Launch: open /Applications/Mailspring.app"
  echo "==> To restore patches when ready: cd $REPO && ./scripts/upgrade.sh $ver"
}

case "${1:-}" in
  "")              cmd_restore_latest ;;
  --list|-l)       cmd_list ;;
  --backup|-b)     [ -z "${2:-}" ] && { echo "ERROR: --backup requires a file argument" >&2; exit 1; }; cmd_restore_backup "$2" ;;
  --vanilla|-v)    cmd_vanilla ;;
  --help|-h)       sed -n '2,18p' "$0" | sed 's|^# ||;s|^#||' ;;
  *)               echo "Unknown arg: $1. Try --help." >&2; exit 1 ;;
esac
