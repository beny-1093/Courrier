#!/usr/bin/env bash
# Apply Courrier branding to a Mailspring .app bundle IN PLACE (no re-download):
#   - rebrand "Mailspring" -> "Courrier" in localized() + the window title
#     (patches/src_intl.js.patch + patches/static_index.html.patch)
#   - inject the Storage prefs-tab icons into the asar
#   - swap the app icon (electron.icns) for the Courrier logo
#   - set CFBundleName to Courrier
# Idempotent: a second run detects branding is present and exits early.
#
# NOTE: does NOT re-sign the bundle — re-signing breaks mailsync (see project
# memory). The macOS bold menu-bar app name stays "Mailspring" (unavoidable
# without a re-signed bundle); everything inside the window becomes Courrier.
#
# Usage: ./scripts/apply-branding.sh [/path/to/Mailspring.app]   (default: /Applications/Mailspring.app)
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:-/Applications/Mailspring.app}"
RES="$APP/Contents/Resources"
ASAR="$RES/app.asar"
BUILD="$REPO_DIR/assets/build"

[ -f "$ASAR" ] || { echo "no app.asar at $ASAR" >&2; exit 1; }
[ -f "$BUILD/courrier.icns" ] || { echo "run scripts/build-icons.sh first (missing $BUILD/courrier.icns)" >&2; exit 1; }

# ---- idempotency: already branded? ----
ALREADY=$(cd "$REPO_DIR" && node -e "
  const a=require('@electron/asar');
  try { process.stdout.write(a.extractFile('$ASAR','static/index.html').toString().includes('<title>Courrier</title>') ? 'yes':'no'); }
  catch(e){ process.stdout.write('no'); }
" 2>/dev/null || echo no)
if [ "$ALREADY" = "yes" ]; then
  echo "already branded — nothing to do."
  exit 0
fi

echo "==> Branding $APP"
[ "${COURRIER_SKIP_QUIT:-}" = "1" ] || { pkill -x Mailspring 2>/dev/null || true; pkill -x mailsync 2>/dev/null || true; sleep 1; }

WORK="$(mktemp -d)"
SRC="$WORK/src"
echo "==> Extracting app.asar"
npx --yes @electron/asar extract "$ASAR" "$SRC"

echo "==> Applying branding text patches"
( cd "$SRC" && patch -p1 < "$REPO_DIR/patches/src_intl.js.patch" )
( cd "$SRC" && patch -p1 < "$REPO_DIR/patches/static_index.html.patch" )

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
ICON_FILE="${ICON_FILE%.icns}.icns"
cp "$BUILD/courrier.icns" "$RES/$ICON_FILE"

# NB: we deliberately do NOT edit Info.plist (e.g. CFBundleName). The bundle is
# ad-hoc signed and its signature SEALS Info.plist — any edit yields "invalid
# Info.plist (plist or signature have been modified)" and macOS refuses to
# launch it. Modified Resources (app.asar, electron.icns) are tolerated by the
# ad-hoc signature at launch, but Info.plist is not. Re-signing to reseal would
# break mailsync (see project memory), so the macOS menu-bar/app name stays
# "Mailspring"; the rebrand lives inside the window (title + all localized text)
# and in the Dock/Finder icon.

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
