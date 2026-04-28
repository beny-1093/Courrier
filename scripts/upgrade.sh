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
rm -rf /Applications/Mailspring.app
cp -R "$PATCHED" /Applications/Mailspring.app
xattr -dr com.apple.quarantine /Applications/Mailspring.app 2>/dev/null || true

echo "==> Done. Mailspring $VERSION installed with patches applied."
echo "    Launch: open /Applications/Mailspring.app"
