#!/usr/bin/env bash
# Install + load the nightly reindex launchd job for the current user.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.courrier.reindex"
DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
mkdir -p "$HOME/Library/LaunchAgents"
sed "s#__REPO_DIR__#$REPO_DIR#g" "$REPO_DIR/launchd/$LABEL.plist" > "$DEST"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$DEST"
echo "Loaded $LABEL (nightly 03:00). Logs: $REPO_DIR/.backups/reindex.log"
