#!/usr/bin/env bash
# Unload + remove the nightly eviction launchd job.
set -euo pipefail
LABEL="com.courrier.evict"
DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$DEST"
echo "Unloaded and removed $LABEL"
