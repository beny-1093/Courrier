#!/usr/bin/env bash
# Install the courrier-storage plugin into the live Mailspring.
# COURRIER_DRY_RUN=1 prints the plan. MAILSPRING_DATA overridable for tests.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
: "${MAILSPRING_DATA:=$HOME/Library/Application Support/Mailspring}"
SRC="$REPO_DIR/plugin/courrier-storage"
DEST="$MAILSPRING_DATA/packages/courrier-storage"

if [ -n "${COURRIER_DRY_RUN:-}" ]; then
  echo "PLAN copy $SRC"
  echo "PLAN dest $DEST"
  exit 0
fi

[ -d "$SRC" ] || { echo "plugin source missing: $SRC" >&2; exit 1; }
mkdir -p "$MAILSPRING_DATA/packages"
rm -rf "$DEST"
cp -R "$SRC" "$DEST"

echo "Installed courrier-storage -> $DEST"
echo "Restart Mailspring, then open Preferences > Storage."
echo "NOTE: the Evict-now button kickstarts the com.courrier.evict launchd job —"
echo "      run scripts/enable-evict.sh once or the button will report it missing."
