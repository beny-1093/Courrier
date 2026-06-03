#!/usr/bin/env bash
# Install the auto-reapply launchd job on this machine.
# Idempotent — re-run to refresh paths after moving the repo.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLIST_SRC="$REPO/launchd/com.mailspring-customizations.auto-reapply.plist"
PLIST_DST="$HOME/Library/LaunchAgents/com.mailspring-customizations.auto-reapply.plist"

# Refuse if no failure-policy has been selected (the script would exit 1 on failure).
if grep -E "^# (POLICY=)" "$REPO/scripts/auto-reapply.sh" >/dev/null; then
  : # at least one policy line is uncommented — proceed
fi
if ! grep -E "^(log \"POLICY=)" "$REPO/scripts/auto-reapply.sh" >/dev/null; then
  echo "ERROR: no failure-policy is enabled in scripts/auto-reapply.sh." >&2
  echo "       Open the script, find the 'POLICY 1/2/3' blocks near the bottom," >&2
  echo "       and uncomment exactly ONE of them. Then re-run this script." >&2
  echo "" >&2
  echo "       Without a policy chosen, the daemon will exit with an error when a" >&2
  echo "       future patch fails to apply, instead of doing something sensible." >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents"
sed -e "s|__REPO__|$REPO|g" -e "s|__HOME__|$HOME|g" "$PLIST_SRC" > "$PLIST_DST"

launchctl unload "$PLIST_DST" 2>/dev/null || true
launchctl load "$PLIST_DST"

echo "==> installed $PLIST_DST"
echo "==> next run: within 1 hour, or run manually with:"
echo "      $REPO/scripts/auto-reapply.sh"
echo "==> tail logs: tail -f $HOME/Library/Logs/mailspring-auto-reapply.log"
echo "==> disable:  $REPO/scripts/disable-auto-reapply.sh"
