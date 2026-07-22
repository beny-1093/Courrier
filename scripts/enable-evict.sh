#!/usr/bin/env bash
# Install + load the nightly eviction launchd job for the current user.
# Usage:
#   ./scripts/enable-evict.sh              install + bootstrap the job
#   ./scripts/enable-evict.sh --render F   only render the plist to file F (no install)
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.courrier.evict"
TEMPLATE="$REPO_DIR/launchd/$LABEL.plist"

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node not found on PATH — install Node / run 'npm install' first." >&2; exit 1; }
NODE_BIN="$(dirname "$NODE")"

# Render the template with a LITERAL string replace via node (already a dependency).
# Both sed and bash 5.2 parameter expansion treat '&' in the replacement as the
# matched text, which would corrupt this repo's path (my_apps&tools). node's
# split().join() has no such special-character behavior.
render() {
  node -e '
    const fs = require("fs");
    const [tpl, repo, nodebin] = process.argv.slice(1);
    // The plist is XML — a literal & (as in my_apps&tools) must be XML-escaped or
    // the file is malformed and launchd/plutil reject it. Escape & first.
    const xml = (x) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let s = fs.readFileSync(tpl, "utf8");
    s = s.split("__REPO_DIR__").join(xml(repo));
    s = s.split("__NODE_BIN__").join(xml(nodebin));
    process.stdout.write(s);
  ' "$TEMPLATE" "$REPO_DIR" "$NODE_BIN"
}

if [ "${1:-}" = "--render" ]; then
  [ -n "${2:-}" ] || { echo "usage: $0 --render <outfile>" >&2; exit 2; }
  render > "$2"
  echo "Rendered -> $2"
  exit 0
fi

mkdir -p "$REPO_DIR/.backups"           # so launchd can open the log files
mkdir -p "$HOME/Library/LaunchAgents"
DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
render > "$DEST"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$DEST"
echo "Loaded $LABEL (nightly 03:15, --apply). Logs: $REPO_DIR/.backups/evict.log"
