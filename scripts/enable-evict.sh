#!/usr/bin/env bash
# Install + load the nightly eviction launchd job for the current user.
# Usage:
#   ./scripts/enable-evict.sh              sync runtime + install + bootstrap the job
#   ./scripts/enable-evict.sh --render F   only render the plist to file F (no install)
#   ./scripts/enable-evict.sh --sync-only  only sync the runtime copy (no install)
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.courrier.evict"

# shellcheck source=lib/launchd-install.sh
source "$REPO_DIR/scripts/lib/launchd-install.sh"
install_job "$REPO_DIR/launchd/$LABEL.plist" "nightly 03:15, --apply" "$@"
