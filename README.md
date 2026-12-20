# Mailspring Customizations

Patches and tooling to maintain a customized Mailspring install while staying current with upstream releases.

## What this is

Mailspring (Foundry376/Mailspring) ships as an Electron `app.asar` archive. This repo holds **text patches** against the unpacked asar contents plus a script to apply them automatically when a new upstream version is released.

No source build required. Each upgrade uses the official prebuilt binary.

## Patches currently applied

| Patch | What it does |
|---|---|
| `patches/src_flux_stores_identity-store.js.patch` | `hasProFeatures()` returns `true` |
| `patches/src_flux_stores_feature-usage-store.js.patch` | Removes per-feature usage quota gating |
| `patches/internal_packages_notifications_lib_items_please-subscribe-notif.js.patch` | Suppresses subscription nag banner |
| `patches/src_intl.js.patch` | Rebrands "Mailspring" → "Courrier" in all localized UI strings |
| `patches/static_index.html.patch` | Window/document title → "Courrier" |

Last verified against: **Mailspring 1.20.1**

## Courrier branding

Courrier is the rebranded/customized build. Branding is **content-only** (asar +
app icon) — we never edit `Info.plist`, because the bundle is ad-hoc signed and
its signature seals `Info.plist`: any edit yields *"invalid Info.plist"* and
macOS refuses to launch. Re-signing to reseal would break `mailsync`, so:

- **In-window text + document title** → "Courrier" (the two branding patches).
- **Dock/Finder app icon** → the Courrier logo (`assets/courrier-logo.png` → `.icns`).
- **Storage preferences tab icon** → `assets/storage-icon.png` (injected into the asar).
- **macOS menu-bar app name stays "Mailspring"** — unavoidable without re-signing.

```bash
./scripts/build-icons.sh          # assets/*.png  ->  assets/build/{courrier.icns, icon-preferences-storage@{1,2}x.png}
./scripts/apply-branding.sh       # brand the INSTALLED /Applications/Mailspring.app in place (no re-download)
```

`apply-branding.sh` is idempotent and backs nothing up itself — take a bundle
backup first (or rely on `upgrade.sh`, which brands automatically during a fresh
install). `build-icons.sh` outputs are committed, so other devices brand without
the source art.

## Switching between Courrier and plain Mailspring

Only one `/Applications/Mailspring.app` can run (`mailsync` refuses to run from a
copy), so this is a **switch**, not two side-by-side apps:

```bash
./scripts/rollback.sh --list                       # see backups + current state
./scripts/rollback.sh --backup Mailspring.app-<ver>-prebrand-<ts>.tar.gz   # back to plain Mailspring icon+name
# That prebrand tarball is the only local un-branding restore point. upgrade.sh
# prunes to the 3 newest backups, but only among the Mailspring.app-<ver>-<ts>
# names it writes itself, so this file is never deleted automatically.
./scripts/rollback.sh --vanilla                    # fresh unpatched upstream (Pro gated, mail works)
./scripts/apply-branding.sh                        # re-apply Courrier branding when you want it back
```

## Upgrading to a new Mailspring version

```bash
cd ~/Downloads/MyMailSpring/mailspring-customizations
./scripts/upgrade.sh 1.20.2     # or whatever the new version is
```

The script:
1. Downloads the official `Mailspring-AppleSilicon.zip` for that version
2. Extracts the asar
3. Applies every `patches/*.patch`
4. Repacks asar with the right unpack manifest
5. Replaces `/Applications/Mailspring.app`

If a patch fails (upstream changed the same lines), the script stops with a `FAILED:` message. Resolve manually and re-run, then regenerate the patch from your edits.

## Adding a new patch

1. Extract a vanilla copy: `npx @electron/asar extract /Applications/Mailspring.app/Contents/Resources/app.asar /tmp/vanilla`
2. Make a working copy: `cp -R /tmp/vanilla /tmp/edited`
3. Edit files in `/tmp/edited`
4. Generate patch: `diff -u /tmp/vanilla/path/to/file.js /tmp/edited/path/to/file.js > patches/path_to_file.js.patch`
5. Commit it.

## Backups

Existing backups before this workflow was set up:
- `~/Downloads/MyMailSpring/backups/Mailspring.app-20260428-132300/` (1.19.1, modified)
- `~/Downloads/MyMailSpring/backups/app-extracted-modified-1.19.1-20260428-132300/`

## Search rebuild (Phase 1)

Mailspring's native search misses email because its index under-covers your mail —
nearly half of messages have no body stored locally, and each thread's index row
holds only part of its text. Courrier rebuilds Mailspring's `ThreadSearch` full-text
index **in place** from the complete local data: every message body in a thread,
participant email addresses, and attachment filenames. The native Mailspring search
bar then searches the richer index directly — no separate UI.

The rebuild runs offline, behind a quit → back up → verify → rollback envelope, so it
never races the running app and always leaves a restore point.

```bash
npm install                    # once (compiles better-sqlite3)
npm test                       # run the full unit + integration suite

./scripts/safe-db.sh reindex   # quit Mailspring, back up, rebuild, verify, relaunch
./scripts/safe-db.sh rollback  # restore the most recent pre-reindex backup

./scripts/enable-reindex.sh    # schedule the rebuild nightly at 03:00 (launchd)
./scripts/disable-reindex.sh   # remove the nightly job
```

- **Always run the rebuild via `safe-db.sh`**, never `node scripts/reindex.js` directly —
  the CLI refuses a bare run against the live DB (it has no backup/quit of its own).
  `safe-db.sh` is the safe entry point.
- Backups are timestamped `.tar.gz` archives in `.backups/` (last 3 kept; git-ignored).
- The rebuild preserves the exact `ThreadSearch` schema, `rowid`, and `content_id`, so
  the native search bar and `mailsync` keep working; it changes only the indexed
  *content* plus a `remove_diacritics 2` tokenizer tidy-up. See
  `docs/superpowers/specs/2026-07-21-courrier-search-rebuild-design.md` for the design
  and `docs/superpowers/plans/2026-07-21-courrier-search-rebuild-phase1.md` for the build.

**Not yet covered (Phase 2):** the ~476 emails whose bodies were never downloaded are
made findable by subject/sender/date/attachment now, but not by body keyword until an
opt-in IMAP backfill fetches their bodies.

## Body backfill (Phase 2)

Mailspring only downloads a message body when you open the message, so old/unopened
mail has no body stored and is invisible to body-keyword search (≈42% of messages
here). The `courrier-backfill` plugin drives Mailspring to fetch the missing bodies
over IMAP — using Mailspring's own authenticated `mailsync` — then a reindex makes
them searchable. It installs as a normal Mailspring plugin (no asar changes, no
re-signing), auto-runs on launch (throttled), and is self-healing.

```bash
./scripts/install-backfill-plugin.sh     # copy the plugin into Mailspring's packages dir
# restart Mailspring — it backfills missing bodies on launch (gentle: ~20 msgs / 5s)
./scripts/safe-db.sh reindex             # index the newly-fetched bodies
./scripts/uninstall-backfill-plugin.sh   # remove the plugin
```

Tuning (optional env, for the whole run): `COURRIER_BACKFILL_START_MS`,
`COURRIER_BACKFILL_BATCH`, `COURRIER_BACKFILL_DELAY_MS`. A handful of bodies may be
un-fetchable (drafts, or messages deleted on the server) and are simply retried on
the next launch.

**Result on this mailbox:** body-less messages dropped from ~493 to ~50 in a couple of
minutes; those emails are now findable by their content after a reindex.

## Attachment-content search (Phase 3)

Matches Outlook's ability to search text *inside* attachments (Outlook gets this
from macOS Spotlight). The reindexer extracts text from document attachments —
PDF via `pdftotext`, Office via `textutil`/XML-unzip, plain-text files — and
appends it to each thread's search row, so a word that appears only inside a PDF
or contract finds the email. It runs inside the offline `safe-db.sh reindex`
(backed up + verified), is best-effort (a failing attachment is skipped), and caps
each file at 32 KB so the index stays lean. Attachments are already downloaded
locally by Mailspring, so no fetching is needed.

```bash
./scripts/safe-db.sh reindex   # extraction happens automatically during reindex
```

**Result on this mailbox:** 157 document attachments indexed; phrases like
`"heads of terms"` or `"procurement specific"` that live only inside PDFs/docs now
surface their emails.

Completes the Outlook-parity search roadmap: full message bodies (Phase 2) +
attachment contents (Phase 3), on top of the in-place index rebuild (Phase 1).

## Future: Cowork connector

A separate plugin under `internal_packages/cowork-connector/` plus an external IMAP-watcher daemon for Titan. Tracked in TODO; not yet scaffolded. The plugin pattern keeps that work isolated from these unlock patches so neither survives the other.
