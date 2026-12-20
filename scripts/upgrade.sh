#!/usr/bin/env bash
# Upgrade Mailspring to a new version with our patches reapplied.
# Usage: ./scripts/upgrade.sh <version>   e.g. ./scripts/upgrade.sh 1.20.2

set -euo pipefail

VERSION="${1:?Usage: $0 <version>  (e.g. 1.20.2)}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$REPO_DIR/.work-$VERSION"
# Same variable rollback.sh reads, so the two always agree on where app
# backups live. Distinct from COURRIER_BACKUP_DIR, which points the nightly
# DB jobs at the runtime mirror.
BACKUP_DIR="${COURRIER_APP_BACKUP_DIR:-$REPO_DIR/.backups}"
# shellcheck source=lib/app-backups.sh
source "$REPO_DIR/scripts/lib/app-backups.sh"
ZIP_URL="https://github.com/Foundry376/Mailspring/releases/download/$VERSION/Mailspring-AppleSilicon.zip"

echo "==> Workdir: $WORK"
rm -rf "$WORK" && mkdir -p "$WORK" && cd "$WORK"

echo "==> Downloading $VERSION"
curl -fL -o app.zip "$ZIP_URL"
unzip -q app.zip
[ -d Mailspring.app ] || { echo "Extraction failed"; exit 1; }

echo "==> Extracting app.asar"
npx --yes @electron/asar extract Mailspring.app/Contents/Resources/app.asar src/

echo "==> Applying patches"
cd src
for p in "$REPO_DIR"/patches/*.patch; do
  name=$(basename "$p" .patch)
  # Convert flat name back to path (replace _ separators heuristically)
  # Patches contain real paths inside, so just feed them to patch -p1 which strips leading dir
  patch -p1 < "$p" || { echo "FAILED: $p"; echo "Conflict — resolve manually then continue."; exit 1; }
done
cd ..

# Branding: inject the Storage prefs-tab icons into the asar tree so RetinaImg
# resolves them. (The two branding TEXT patches — intl + index.html — are already
# applied by the loop above.) The app-icon swap happens during bundle assembly
# below. We do NOT touch Info.plist — it is sealed by the ad-hoc signature and
# any edit makes macOS refuse to launch (see scripts/apply-branding.sh).
if [ -f "$REPO_DIR/assets/build/icon-preferences-storage@2x.png" ]; then
  echo "==> Injecting Storage tab icons"
  mkdir -p src/static/images/preferences/tabs
  cp "$REPO_DIR/assets/build/icon-preferences-storage@1x.png" src/static/images/preferences/tabs/
  cp "$REPO_DIR/assets/build/icon-preferences-storage@2x.png" src/static/images/preferences/tabs/
fi

echo "==> Repacking app.asar"
node "$REPO_DIR/scripts/pack-asar.js" src build

echo "==> Assembling patched .app bundle"
PATCHED="Mailspring-$VERSION-patched.app"
cp -R Mailspring.app "$PATCHED"
rm -rf "$PATCHED/Contents/Resources/app.asar" "$PATCHED/Contents/Resources/app.asar.unpacked"
cp build/app.asar "$PATCHED/Contents/Resources/app.asar"
cp -R build/app.asar.unpacked "$PATCHED/Contents/Resources/app.asar.unpacked"
chmod +x "$PATCHED/Contents/Resources/app.asar.unpacked/mailsync"

# Swap the app icon for the Courrier logo (Resources are tolerated by the ad-hoc
# signature; Info.plist is NOT touched, so CFBundleIconFile stays electron.icns).
if [ -f "$REPO_DIR/assets/build/courrier.icns" ]; then
  echo "==> Applying Courrier app icon"
  ICON_FILE=$(defaults read "$PATCHED/Contents/Info.plist" CFBundleIconFile 2>/dev/null || echo electron.icns)
  cp "$REPO_DIR/assets/build/courrier.icns" "$PATCHED/Contents/Resources/${ICON_FILE%.icns}.icns"
fi

echo "==> Installing to /Applications (will quit running Mailspring)"
pkill -x Mailspring 2>/dev/null || true
pkill -x mailsync 2>/dev/null || true
sleep 1

# Backup the currently-installed bundle BEFORE overwriting (rescue target for rollback.sh).
# Only meaningful if the existing install was patched — if it's vanilla, this preserves
# vanilla, which is still a valid "I need to send mail NOW" rollback target.
if [ -d /Applications/Mailspring.app ]; then
  mkdir -p "$BACKUP_DIR"
  OLD_VER=$(cd "$REPO_DIR" && node -e "
    const a=require('@electron/asar');
    try { console.log(JSON.parse(a.extractFile('/Applications/Mailspring.app/Contents/Resources/app.asar','package.json')).version); }
    catch (e) { console.log('unknown'); }
  " 2>/dev/null || echo "unknown")
  TS=$(date +%Y%m%d-%H%M%S)
  BACKUP_FILE="$BACKUP_DIR/Mailspring.app-${OLD_VER}-${TS}.tar.gz"
  echo "==> Backing up current install → $(basename "$BACKUP_FILE")"
  tar -czf "$BACKUP_FILE" -C /Applications Mailspring.app
  # Keep only the most recent 3 backups this script wrote. Never touches
  # the prebrand or pre-vanilla restore points (see lib/app-backups.sh).
  prune_app_backups
fi

rm -rf /Applications/Mailspring.app
cp -R "$PATCHED" /Applications/Mailspring.app
xattr -dr com.apple.quarantine /Applications/Mailspring.app 2>/dev/null || true

echo "==> Done. Mailspring $VERSION installed with patches applied."
echo "    Launch:   open /Applications/Mailspring.app"
echo "    Rollback: $REPO_DIR/scripts/rollback.sh --list"
