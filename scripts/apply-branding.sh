#!/usr/bin/env bash
# Apply Courrier branding to a Mailspring .app bundle IN PLACE (no re-download):
#   - rebrand "Mailspring" -> "Courrier" in localized() + the window title
#     (patches/src_intl.js.patch + patches/static_index.html.patch)
#   - inject the Storage prefs-tab icons into the asar
#   - swap the app icon (electron.icns) for the Courrier logo
#
# Idempotent via a FINGERPRINT of the branding inputs (both patch files + all built
# icons), stored at Contents/Resources/.courrier-branding. A rerun is a no-op only
# when nothing changed; re-export the artwork and the rerun reinstalls it. (Keying
# the guard on "is the title already Courrier?" would silently keep a stale icon.)
#
# NOTE: does NOT re-sign the bundle — re-signing breaks mailsync (see project
# memory) — and never edits Info.plist, which the ad-hoc signature SEALS: any edit
# yields "invalid Info.plist" and macOS refuses to launch. Consequence: the macOS
# menu-bar application name stays "Mailspring". Everything inside the window, the
# Dock/Finder icon, and the Storage tab icon become Courrier.
#
# Usage: ./scripts/apply-branding.sh [/path/to/Mailspring.app] [--force]
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP="/Applications/Mailspring.app"
FORCE=0
for a in "$@"; do
  case "$a" in
    --force) FORCE=1 ;;
    -*) echo "unknown option: $a" >&2; exit 2 ;;
    *) APP="$a" ;;
  esac
done

RES="$APP/Contents/Resources"
ASAR="$RES/app.asar"
# Overridable so a caller can brand from an alternate icon set (and so tests never
# have to mutate the repo's shared assets/build, which would race parallel tests).
BUILD="${COURRIER_BUILD_DIR:-$REPO_DIR/assets/build}"
STAMP="$RES/.courrier-branding"

[ -f "$ASAR" ] || { echo "no app.asar at $ASAR" >&2; exit 1; }
[ -f "$BUILD/courrier.icns" ] || { echo "run scripts/build-icons.sh first (missing $BUILD/courrier.icns)" >&2; exit 1; }

# Fingerprint every input that affects the installed result.
FINGERPRINT="$(cat \
  "$REPO_DIR/patches/src_intl.js.patch" \
  "$REPO_DIR/patches/static_index.html.patch" \
  "$BUILD/courrier.icns" \
  "$BUILD/icon-preferences-storage@1x.png" \
  "$BUILD/icon-preferences-storage@2x.png" \
  2>/dev/null | shasum -a 256 | awk '{print $1}')"

if [ "$FORCE" -ne 1 ] && [ -f "$STAMP" ] && [ "$(cat "$STAMP" 2>/dev/null)" = "$FINGERPRINT" ]; then
  echo "already branded and up to date — nothing to do. (--force to reapply)"
  exit 0
fi

echo "==> Branding $APP"
[ "${COURRIER_SKIP_QUIT:-}" = "1" ] || { pkill -x Mailspring 2>/dev/null || true; pkill -x mailsync 2>/dev/null || true; sleep 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
SRC="$WORK/src"
echo "==> Extracting app.asar"
npx --yes @electron/asar extract "$ASAR" "$SRC"

# Text patches are applied only if not already present, so a rerun after an
# artwork-only change cannot double-patch (patch would fail on an applied hunk).
if grep -q "<title>Courrier</title>" "$SRC/static/index.html" 2>/dev/null; then
  echo "==> Text branding already present — leaving as is"
else
  echo "==> Applying branding text patches"
  ( cd "$SRC" && patch -p1 < "$REPO_DIR/patches/src_intl.js.patch" )
  ( cd "$SRC" && patch -p1 < "$REPO_DIR/patches/static_index.html.patch" )
fi

echo "==> Injecting Storage tab icons"
mkdir -p "$SRC/static/images/preferences/tabs"
cp "$BUILD/icon-preferences-storage@1x.png" "$SRC/static/images/preferences/tabs/"
cp "$BUILD/icon-preferences-storage@2x.png" "$SRC/static/images/preferences/tabs/"

echo "==> Repacking app.asar"
node "$REPO_DIR/scripts/pack-asar.js" "$SRC" "$WORK/out"
rm -rf "$ASAR" "$RES/app.asar.unpacked"
cp "$WORK/out/app.asar" "$ASAR"
# app.asar.unpacked only exists when the tree has unpackable files (mailsync,
# *.node, …). A real Mailspring bundle always does; the guard keeps unit
# fixtures (minimal trees) working too.
if [ -d "$WORK/out/app.asar.unpacked" ]; then
  cp -R "$WORK/out/app.asar.unpacked" "$RES/app.asar.unpacked"
  chmod +x "$RES/app.asar.unpacked/mailsync" 2>/dev/null || true
fi

echo "==> Swapping app icon"
ICON_FILE=$(defaults read "$APP/Contents/Info.plist" CFBundleIconFile 2>/dev/null || echo electron.icns)
cp "$BUILD/courrier.icns" "$RES/${ICON_FILE%.icns}.icns"

printf '%s' "$FINGERPRINT" > "$STAMP"

# Refresh the icon so Finder/Dock pick up the new .icns (bundle mtime + icon services).
if [ "${COURRIER_SKIP_ICON_CACHE:-}" != "1" ]; then
  touch "$APP"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister \
    -f "$APP" 2>/dev/null || true
  rm -rf "$HOME/Library/Caches/com.apple.iconservices.store" 2>/dev/null || true
  killall Dock 2>/dev/null || true
fi

echo "Branded $APP as Courrier."
[ "${COURRIER_NO_RELAUNCH:-}" = "1" ] || open -a "$APP" 2>/dev/null || true
