#!/usr/bin/env bash
# Auto-reapply patches after Mailspring auto-updates itself.
#
# Run periodically via launchd (see scripts/enable-auto-reapply.sh).
# Detects when /Applications/Mailspring.app was just replaced by an upstream
# auto-update, then re-runs ./upgrade.sh <current-version>.
#
# Idempotent: if patches are already present, exits silently.
#
# Logs to ~/Library/Logs/mailspring-auto-reapply.log

set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$HOME/Library/Logs/mailspring-auto-reapply.log"
APP_ASAR="/Applications/Mailspring.app/Contents/Resources/app.asar"
STATE_FILE="$HOME/.config/mailspring-customizations/auto-reapply-state.json"

mkdir -p "$(dirname "$STATE_FILE")" "$(dirname "$LOG")"

log() { echo "[$(date '+%Y-%m-%dT%H:%M:%S%z')] $*" >> "$LOG"; }

if [ ! -f "$APP_ASAR" ]; then
  log "Mailspring not installed; nothing to do."
  exit 0
fi

# Detect current state: installed version + whether patches are present.
# Must run from $REPO so node resolves @electron/asar via package "exports" (ESM-only in 4.x).
CUR_VERSION=$(cd "$REPO" && node -e "
  const a=require('@electron/asar');
  console.log(JSON.parse(a.extractFile('$APP_ASAR','package.json')).version);
" 2>/dev/null || echo "")

PATCH_OK=$(cd "$REPO" && node -e "
  const a=require('@electron/asar');
  const f=a.extractFile('$APP_ASAR','src/flux/stores/identity-store.js').toString();
  process.stdout.write(/hasProFeatures\(\)\s*\{\s*return true;/.test(f) ? 'yes' : 'no');
" 2>/dev/null || echo "no")

if [ "$PATCH_OK" = "yes" ]; then
  # Already patched — nothing to do. Exit silently.
  exit 0
fi

if [ -z "$CUR_VERSION" ]; then
  log "ERROR: could not determine installed Mailspring version. Aborting."
  exit 1
fi

log "Patches missing — Mailspring is at $CUR_VERSION. Attempting re-apply."

# Try to re-apply.
if "$REPO/scripts/upgrade.sh" "$CUR_VERSION" >> "$LOG" 2>&1; then
  log "SUCCESS: patches re-applied to $CUR_VERSION."
  echo "{\"lastReapplied\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"version\": \"$CUR_VERSION\", \"status\": \"ok\"}" > "$STATE_FILE"
  # macOS notification
  osascript -e "display notification \"Mailspring updated to $CUR_VERSION — Pro patches re-applied.\" with title \"mailspring-customizations\"" 2>/dev/null || true
  exit 0
fi

# ─── Patch FAILED — policy decision below ─────────────────────────────────────
# This block executes when one of the patches no longer applies cleanly
# (e.g. Foundry refactored a function we depend on).
#
# TODO (USER): pick ONE of the three policies below by uncommenting it.
# Then commit + run scripts/enable-auto-reapply.sh
#
# All policies log the failure. The difference is what they do AFTER logging.
#
# ─── POLICY 1: notify only (most conservative) ─── ACTIVE
# Vanilla Mailspring keeps running. You see the upsell modals until you intervene.
# Best for: you'd rather know immediately and fix manually.
# Rescue: `./scripts/rollback.sh` restores the last known-good patched bundle.

log "POLICY=notify-only — leaving vanilla $CUR_VERSION in place."
osascript -e "display alert \"Mailspring patch failed\" message \"Foundry shipped $CUR_VERSION and a patch no longer applies. To restore patches: cd $REPO && ./scripts/upgrade.sh $CUR_VERSION   (or for immediate rescue: ./scripts/rollback.sh)\" as critical" 2>/dev/null || true
exit 2
#
# ─── POLICY 2: rollback to last-known-good (most invisible) ───
# Restore the previously patched bundle from backup. You stay on an older version
# until you manually fix patches for the new one.
# Best for: stability > having the latest features.
#
# BACKUP_DIR="${COURRIER_APP_BACKUP_DIR:-$REPO/.backups}"
# source "$REPO/scripts/lib/app-backups.sh"
# LATEST_BACKUP=""
# while IFS= read -r -d '' LATEST_BACKUP; do break; done < <(list_app_backups_newest_first)
# # NB: that is the newest backup of ANY kind. If the prebrand or a pre-vanilla
# # snapshot is newest, this policy would "roll back" to an unbranded or vanilla
# # bundle. Filter with is_prunable_app_backup (the upgrade.sh-written ones) if
# # this policy is ever switched on.
# if [ -n "$LATEST_BACKUP" ]; then
#   log "POLICY=rollback — restoring $LATEST_BACKUP"
#   pkill -x Mailspring 2>/dev/null; pkill -x mailsync 2>/dev/null; sleep 1
#   rm -rf /Applications/Mailspring.app
#   tar -xzf "$LATEST_BACKUP" -C /Applications/
#   osascript -e "display notification \"Rolled back to last patched version. Investigate $CUR_VERSION patch failure.\" with title \"mailspring-customizations\"" 2>/dev/null || true
#   exit 3
# else
#   log "POLICY=rollback — no backup found; falling through to notify-only."
#   osascript -e "display alert \"Mailspring patch failed (no rollback available)\" message \"Run: cd $REPO && ./scripts/upgrade.sh $CUR_VERSION\" as critical" 2>/dev/null || true
#   exit 2
# fi
#
# ─── POLICY 3: try-each-patch-individually (most informative) ───
# Apply each .patch file separately. Whichever ones still apply, keep.
# Whichever fail, leave that file untouched and log specifically which one.
# Best for: you want to know exactly which patches need updating.
#
# log "POLICY=try-each — falling back to per-patch application."
# # (Implementation lives in scripts/try-each-patch.sh — would need to be written if you pick this.)
# # For now this policy just falls through to notify-only.
# osascript -e "display alert \"Mailspring patch failed\" message \"Per-patch fallback not yet implemented. Run upgrade.sh manually.\" as critical" 2>/dev/null || true
# exit 2

# ─── DEFAULT (no policy chosen yet) ───
log "ERROR: patch failed and no policy is selected. Edit $0 and uncomment one of POLICY 1/2/3, then re-enable the launchd job."
osascript -e "display alert \"Mailspring patch failed — no policy set\" message \"$CUR_VERSION patch failed. Edit $0 to pick a policy.\" as critical" 2>/dev/null || true
exit 1
