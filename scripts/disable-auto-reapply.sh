#!/usr/bin/env bash
set -euo pipefail
PLIST="$HOME/Library/LaunchAgents/com.mailspring-customizations.auto-reapply.plist"
if [ -f "$PLIST" ]; then
  launchctl unload "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "auto-reapply unloaded and plist removed"
else
  echo "auto-reapply not installed (no plist at $PLIST)"
fi
