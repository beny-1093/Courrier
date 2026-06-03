#!/usr/bin/env bash
# Upgrade Mailspring to a new version with our patches reapplied.
# Usage: ./scripts/upgrade.sh <version>   e.g. ./scripts/upgrade.sh 1.20.2

set -euo pipefail

VERSION="${1:?Usage: $0 <version>  (e.g. 1.20.2)}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$REPO_DIR/.work-$VERSION"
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

echo "==> Repacking app.asar"
node "$REPO_DIR/scripts/pack-asar.js" src build

echo "==> Assembling patched .app bundle"
PATCHED="Mailspring-$VERSION-patched.app"
cp -R Mailspring.app "$PATCHED"
rm -rf "$PATCHED/Contents/Resources/app.asar" "$PATCHED/Contents/Resources/app.asar.unpacked"
cp build/app.asar "$PATCHED/Contents/Resources/app.asar"
cp -R build/app.asar.unpacked "$PATCHED/Contents/Resources/app.asar.unpacked"
chmod +x "$PATCHED/Contents/Resources/app.asar.unpacked/mailsync"

echo "==> Installing to /Applications (will quit running Mailspring)"
pkill -x Mailspring 2>/dev/null || true
pkill -x mailsync 2>/dev/null || true
sleep 1

# Backup the currently-installed bundle BEFORE overwriting (rescue target for rollback.sh).
# Only meaningful if the existing install was patched — if it's vanilla, this preserves
# vanilla, which is still a valid "I need to send mail NOW" rollback target.
BACKUP_DIR="$REPO_DIR/.backups"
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
  # Keep only the most recent 3 backups
  ls -1t "$BACKUP_DIR"/Mailspring.app-*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f
fi

rm -rf /Applications/Mailspring.app
cp -R "$PATCHED" /Applications/Mailspring.app
xattr -dr com.apple.quarantine /Applications/Mailspring.app 2>/dev/null || true

echo "==> Done. Mailspring $VERSION installed with patches applied."
echo "    Launch:   open /Applications/Mailspring.app"
echo "    Rollback: $REPO_DIR/scripts/rollback.sh --list"
