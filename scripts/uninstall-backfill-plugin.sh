#!/usr/bin/env bash
# Remove the courrier-backfill plugin from the live Mailspring.
set -euo pipefail
: "${MAILSPRING_DATA:=$HOME/Library/Application Support/Mailspring}"
DEST="$MAILSPRING_DATA/packages/courrier-backfill"
if [ -n "${COURRIER_DRY_RUN:-}" ]; then echo "PLAN remove $DEST"; exit 0; fi
rm -rf "$DEST"
echo "Removed $DEST (restart Mailspring to unload)."
