#!/usr/bin/env bash
# Build the Courrier app icon (.icns) and the Storage prefs-tab icons from the
# source art in assets/. Outputs to assets/build/ (committed, so other devices
# can brand without re-running this — and without needing swiftc).
#
# The source art is an OPAQUE square: a near-black frame around a dark squircle.
# Shipped raw it renders as a hard-cornered black box in the Dock and in the
# preferences toolbar, so every raster is first passed through scripts/icon-prep.sh,
# which masks the art to a transparent-cornered squircle. See that script for why
# the mask must be geometric rather than colour-keyed.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ASSETS="$REPO_DIR/assets"
OUT="$ASSETS/build"
PREP="$REPO_DIR/scripts/icon-prep.sh"

# Accept whichever format the art was exported as (macOS Preview gives .tiff,
# earlier art was .png). If several exist, use the most recently modified so an
# update in either format wins.
pick_source() {
  local base="$1" newest="" f
  for f in "$ASSETS/$base".png "$ASSETS/$base".tiff "$ASSETS/$base".tif; do
    [ -f "$f" ] || continue
    if [ -z "$newest" ] || [ "$f" -nt "$newest" ]; then newest="$f"; fi
  done
  [ -n "$newest" ] || { echo "no source art for $base (looked for .png/.tiff/.tif in $ASSETS)" >&2; exit 1; }
  printf '%s' "$newest"
}

SRC_LOGO="$(pick_source courrier-logo)"
SRC_STORAGE="$(pick_source storage-icon)"
echo "Using app icon art:  $(basename "$SRC_LOGO")"
echo "Using storage art:   $(basename "$SRC_STORAGE")"

mkdir -p "$OUT"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# ---- masked masters ----
# 0.82 for the app icon: macOS icon grids expect padding baked in, leaving room
# for the system drop shadow. 0.92 for the toolbar icon: no shadow there, and it
# must hold its own next to Mailspring's own full-bleed tab tiles.
"$PREP" "$SRC_LOGO"    "$TMP/icon-master.png"    --size 1024 --content-ratio 0.82
"$PREP" "$SRC_STORAGE" "$TMP/storage-master.png" --size 1024 --content-ratio 0.92

# ---- app icon: iconset -> icns ----
ICONSET="$TMP/courrier.iconset"
mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$TMP/icon-master.png" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  dbl=$((size * 2))
  sips -z "$dbl" "$dbl" "$TMP/icon-master.png" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$TMP/courrier.icns"

# ---- prefs tab icons: 40x40 @1x, 80x80 @2x (matches Mailspring's own tabs) ----
sips -z 40 40 "$TMP/storage-master.png" --out "$TMP/icon-preferences-storage@1x.png" >/dev/null
sips -z 80 80 "$TMP/storage-master.png" --out "$TMP/icon-preferences-storage@2x.png" >/dev/null

# Publish atomically so concurrent readers never see a half-written file.
cp "$TMP/icon-master.png" "$TMP/courrier-icon-master.png"
for f in courrier.icns courrier-icon-master.png "icon-preferences-storage@1x.png" "icon-preferences-storage@2x.png"; do
  mv -f "$TMP/$f" "$OUT/$f"
done

echo "Built -> $OUT (courrier.icns, courrier-icon-master.png, icon-preferences-storage@1x/@2x.png)"
