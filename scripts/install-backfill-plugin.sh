#!/usr/bin/env bash
# Install the courrier-backfill plugin into the live Mailspring.
# COURRIER_DRY_RUN=1 prints the plan. MAILSPRING_DATA overridable for tests.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
: "${MAILSPRING_DATA:=$HOME/Library/Application Support/Mailspring}"
SRC="$REPO_DIR/plugin/courrier-backfill"
DEST="$MAILSPRING_DATA/packages/courrier-backfill"

if [ -n "${COURRIER_DRY_RUN:-}" ]; then
  echo "PLAN copy $SRC"
  echo "PLAN dest $DEST"
  echo "PLAN (restart Mailspring to load; it backfills missing bodies on launch)"
  exit 0
fi

[ -d "$SRC" ] || { echo "plugin source missing: $SRC" >&2; exit 1; }
mkdir -p "$MAILSPRING_DATA/packages"
rm -rf "$DEST"
cp -R "$SRC" "$DEST"
echo "Installed courrier-backfill -> $DEST"
echo "Restart Mailspring to load it. It backfills missing bodies on launch (throttled)."
