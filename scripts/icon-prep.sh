#!/usr/bin/env bash
# Wrapper around scripts/lib/icon-prep.swift — compiles it once into a cached
# binary, then forwards all arguments.
#
# Requires the Xcode Command Line Tools (swiftc). This is a DEV-ONLY dependency:
# the prepared icons in assets/build/ are committed, so installing Courrier on
# another machine never needs it.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$REPO_DIR/scripts/lib/icon-prep.swift"
BIN_DIR="${COURRIER_ICON_BIN_DIR:-$REPO_DIR/.iconbin}"
BIN="$BIN_DIR/icon-prep"

command -v swiftc >/dev/null 2>&1 || {
  echo "icon-prep needs swiftc (Xcode Command Line Tools): xcode-select --install" >&2
  echo "Not needed to install Courrier — assets/build/ icons are committed." >&2
  exit 1
}

mkdir -p "$BIN_DIR"
# Rebuild only when the source is newer than the cached binary.
if [ ! -x "$BIN" ] || [ "$SRC" -nt "$BIN" ]; then
  swiftc -O "$SRC" -o "$BIN" >&2
fi

exec "$BIN" "$@"
