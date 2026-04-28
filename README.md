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

Last verified against: **Mailspring 1.20.1**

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

## Future: Cowork connector

A separate plugin under `internal_packages/cowork-connector/` plus an external IMAP-watcher daemon for Titan. Tracked in TODO; not yet scaffolded. The plugin pattern keeps that work isolated from these unlock patches so neither survives the other.
