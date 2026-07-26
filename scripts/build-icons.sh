#!/usr/bin/env bash
# Build the Courrier app icon (.icns) and the Storage prefs-tab icons from the
# source art in assets/. Outputs to assets/build/ (committed, so other devices
# can brand without rebuilding).
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_LOGO="$REPO_DIR/assets/courrier-logo.png"
SRC_STORAGE="$REPO_DIR/assets/storage-icon.png"
OUT="$REPO_DIR/assets/build"

[ -f "$SRC_LOGO" ] || { echo "missing $SRC_LOGO" >&2; exit 1; }
[ -f "$SRC_STORAGE" ] || { echo "missing $SRC_STORAGE" >&2; exit 1; }
mkdir -p "$OUT"

# Build into a private temp dir, then atomically move each artifact into place —
# so concurrent callers (parallel test files) can never read a half-written file.
TMP="$(mktemp -d)"
ICONSET="$TMP/courrier.iconset"
mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$SRC_LOGO" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  dbl=$((size * 2))
  sips -z "$dbl" "$dbl" "$SRC_LOGO" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$TMP/courrier.icns"

# prefs tab icons: 40x40 @1x, 80x80 @2x (matches Mailspring's own tabs)
sips -z 40 40 "$SRC_STORAGE" --out "$TMP/icon-preferences-storage@1x.png" >/dev/null
sips -z 80 80 "$SRC_STORAGE" --out "$TMP/icon-preferences-storage@2x.png" >/dev/null

for f in courrier.icns "icon-preferences-storage@1x.png" "icon-preferences-storage@2x.png"; do
  mv -f "$TMP/$f" "$OUT/$f"
done
rm -rf "$TMP"
echo "Built -> $OUT (courrier.icns, icon-preferences-storage@1x/@2x.png)"
