#!/usr/bin/env bash
# Shared install logic for the nightly launchd jobs.
#
# launchd agents CANNOT read ~/Documents (macOS TCC): running the repo copy
# fails with "Operation not permitted" before the script even starts. So the
# enable scripts sync a runnable runtime copy (scripts/ src/ node_modules/)
# to ~/Library/Application Support/Courrier and point the job there.
#
# Caller must set: REPO_DIR, LABEL. Provides: RUNTIME_DIR, sync_runtime,
# render_plist, install_job. Supports --render <file> and --sync-only.

RUNTIME_DIR="${COURRIER_RUNTIME_DIR:-$HOME/Library/Application Support/Courrier}"

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node not found on PATH — install Node / run 'npm install' first." >&2; exit 1; }
NODE_BIN="$(dirname "$NODE")"

sync_runtime() {
  mkdir -p "$RUNTIME_DIR"
  # --delete keeps the runtime an exact mirror; .backups is preserved (logs +
  # DB snapshots created by the nightly runs live there).
  rsync -a --delete --exclude '.backups' \
    "$REPO_DIR/scripts" "$REPO_DIR/src" "$REPO_DIR/package.json" "$REPO_DIR/node_modules" \
    "$RUNTIME_DIR/"
  mkdir -p "$RUNTIME_DIR/.backups"
}

# Literal string replace via node (sed/bash treat '&' in replacements as the
# matched text, corrupting this repo's path: my_apps&tools). Values are also
# XML-escaped — the plist is XML and a raw & makes it malformed.
render_plist() {
  local template="$1"
  node -e '
    const fs = require("fs");
    const [tpl, runtime, nodebin] = process.argv.slice(1);
    const xml = (x) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let s = fs.readFileSync(tpl, "utf8");
    s = s.split("__RUNTIME_DIR__").join(xml(runtime));
    s = s.split("__NODE_BIN__").join(xml(nodebin));
    process.stdout.write(s);
  ' "$template" "$RUNTIME_DIR" "$NODE_BIN"
}

install_job() {
  local template="$1" note="$2"
  case "${3:-}" in
    --render)
      [ -n "${4:-}" ] || { echo "usage: $0 --render <outfile>" >&2; exit 2; }
      render_plist "$template" > "$4"
      echo "Rendered -> $4"
      exit 0
      ;;
    --sync-only)
      sync_runtime
      echo "Synced runtime -> $RUNTIME_DIR"
      exit 0
      ;;
  esac

  sync_runtime
  mkdir -p "$HOME/Library/LaunchAgents"
  local dest="$HOME/Library/LaunchAgents/$LABEL.plist"
  render_plist "$template" > "$dest"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$dest"
  echo "Loaded $LABEL ($note). Logs: $RUNTIME_DIR/.backups/"
}
