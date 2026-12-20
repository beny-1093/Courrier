#!/usr/bin/env bash
# Shared listing/pruning for the Mailspring.app tarballs in .backups/.
# Sourced by upgrade.sh and rollback.sh — one audited implementation for both,
# so they cannot disagree about which snapshot is newest or which may be
# deleted. Expects BACKUP_DIR to already be set by the caller.
#
# The DB-snapshot equivalent is in mailspring-safety.sh; this is the same shape
# applied to app bundles, with one difference called out at the sort below.

# The names upgrade.sh itself writes:
#   Mailspring.app-<version>-<YYYYmmdd>-<HHMMSS>.tar.gz
# where <version> is one hyphen-free field ("1.19.1", or "unknown" when the
# installed bundle's app.asar can't be read).
#
# An allowlist, deliberately. The prune used to glob Mailspring.app-*.tar.gz,
# which also matched:
#   - Mailspring.app-<ver>-prebrand-<ts>.tar.gz — the only local un-branding
#     restore point (166 MB, made by hand, documented in README). Just one
#     existed, so keep-3 spared it; three more upgrade.sh runs would not have.
#   - Mailspring.app-pre-vanilla-<ts>.tar.gz — the snapshot rollback.sh
#     --vanilla takes of the current install before clobbering it.
# Excluding those two by name would protect only what we thought of today.
# Matching just what upgrade.sh writes inverts the default: anything else in
# .backups/, including the next hand-made rescue tarball, survives without
# anyone remembering to exempt it. The cost is that those files are never
# reclaimed automatically — they are the user's to delete, which is the right
# side to err on for a 166 MB file you only need when branding has gone wrong.
#
# Kept in a variable because bash 3.2 (/bin/bash, what `env bash` resolves to
# for launchd) treats a quoted =~ operand as a literal string.
APP_BACKUP_PRUNABLE_RE='^Mailspring\.app-[^-]+-[0-9]{8}-[0-9]{6}\.tar\.gz$'

# True when upgrade.sh wrote this file, i.e. when the prune owns it. Takes a
# path or a bare basename.
is_prunable_app_backup() {
  [[ "${1##*/}" =~ $APP_BACKUP_PRUNABLE_RE ]]
}

# `<sort key>\t<path>` records, NUL-delimited, newest first.
#
# NUL throughout, never an `ls | xargs` pipeline: whitespace splitting is what
# silently broke the DB prune for ~5 months (66e06da — 295 snapshots, 63 GB,
# because the runtime mirror launchd executes lives under "Application
# Support"). BACKUP_DIR is "$REPO/.backups" here, which has no space today, so
# this one is latent — but the repo is synced across devices through the
# my_apps&tools workspace and a spaced clone path is one `git clone` away.
#
# Keyed on the trailing <YYYYmmdd>-<HHMMSS>, not on the whole name as the DB
# lister can afford: an app tarball is Mailspring.app-<version>-<timestamp>, so
# a reverse-lexical sort of the whole name orders by version first and a
# downgrade (1.9.0 installed after 1.20.3) would look like the oldest backup.
# mtime is not used either: the name records when the snapshot was taken and
# survives copying, while mtime does not.
#
# A name with no trailing timestamp (a hand-made Mailspring.app-foo.tar.gz)
# yields a non-numeric key and sorts above the dated ones. It is never prunable,
# so this only affects where it appears in `rollback.sh --list`.
list_app_backups_keyed_newest_first() {
  local f base ts day
  while IFS= read -r -d '' f; do
    base="${f##*/}"; base="${base%.tar.gz}"
    ts="${base##*-}"                    # HHMMSS
    day="${base%-*}"; day="${day##*-}"  # YYYYmmdd
    printf '%s-%s\t%s\0' "$day" "$ts" "$f"
  done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'Mailspring.app-*.tar.gz' -print0 2>/dev/null) \
    | sort -zr
}

# Paths only, NUL-delimited, newest first. Every consumer reads this.
list_app_backups_newest_first() {
  local rec
  while IFS= read -r -d '' rec; do
    printf '%s\0' "${rec#*$'\t'}"
  done < <(list_app_backups_keyed_newest_first)
}

# Keep the COURRIER_BACKUP_KEEP (default 3) most recent upgrade-written
# snapshots. Protected tarballs are neither counted nor deleted: counting them
# would let three of them push every real snapshot out of the window.
prune_app_backups() {
  local keep="${COURRIER_BACKUP_KEEP:-3}"
  local n=0 f
  while IFS= read -r -d '' f; do
    is_prunable_app_backup "$f" || continue
    n=$((n + 1))
    if [ "$n" -gt "$keep" ]; then
      rm -f "$f"
    fi
  done < <(list_app_backups_newest_first)
}
