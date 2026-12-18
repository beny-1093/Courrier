# Courrier

Toolkit that customizes the installed Mailspring app in place: Pro-unlock patches, search rebuild, body backfill, attachment-content search, tiered storage and "Courrier" branding. It is not a standalone app.

## Project knowledge

### Hard constraints (don't re-attempt)
- **A separate Courrier.app is impossible on this Mac.** macOS ties Mailspring's notarized, hardened-runtime `mailsync` binary to the original `/Applications/Mailspring.app`; it exits with code 2 from any copy, even unmodified, re-signed or provenance-stripped. A real standalone app would need Apple Developer signing and notarization. The abandoned experiment was the `courrier-test-instance` branch.
- **Never edit `Info.plist`** (e.g. `CFBundleName`). The bundle is ad-hoc signed and the signature seals `Info.plist`; any edit gives "invalid Info.plist" and macOS refuses to launch the app. Modified Resources (`app.asar`, `electron.icns`) are tolerated. So the macOS menu-bar name stays "Mailspring", while window text, document title, Dock/Finder icon and the Storage tab icon say Courrier.
- **The Evict-now button must not spawn `evict.sh` from inside Mailspring.** In that context `pkill`/`pgrep` can't see the app, so the quit-check falsely passes and eviction once ran against the live app. The button runs `launchctl kickstart gui/<uid>/com.courrier.evict` instead.
- **launchd can't read `~/Documents` (TCC).** The nightly jobs run a runtime copy that `enable-*.sh` rsyncs to `~/Library/Application Support/Courrier/` (scripts + src + node_modules; logs and backups in its `.backups/`). Re-run the enable script after changing job code.

### What's built (all applied to the live Mailspring, on `main`)
- **Search rebuild:** `scripts/safe-db.sh reindex` rebuilds the `ThreadSearch` FTS5 index in place (quit → backup → reindex → verify → rollback), adding attachment filenames, full participants and `remove_diacritics 2`. Reindexer in `src/reindex/` (better-sqlite3, node:test).
- **Body backfill:** `plugin/courrier-backfill/` (install with `scripts/install-backfill-plugin.sh`) drives `Actions.fetchBodies` for messages without a local body, automatically on launch and throttled. The original search problem was ~42% of messages having no local body.
- **Attachment-content search:** the reindexer extracts text from PDF (`pdftotext`), Office (`textutil` / unzipped XML) and text attachments. Attachment path: `files/<id.toLowerCase()[0:2]>/<[2:4]>/<lc>/` (see `pathForFile` in `attachment-store.js`).
- **Tiered storage:** a `CourrierTextCache` table in `edgehill.db` keeps stripped body and attachment text, so search survives eviction. `src/reindex/evict.js` + `scripts/evict.sh` (dry run by default, `--apply`; cap = `COURRIER_CAP_BYTES` > config `courrier-storage.capMB` > 4 GB). `plugin/courrier-storage` adds the "Storage" preferences tab. Evicted bodies and attachments are re-fetched from the server on demand (safety gate verified 2026-07-22 with `scripts/safety-gate-probe.js`).
- **Nightly jobs (launchd):** `com.courrier.reindex` 03:00 and `com.courrier.evict` 03:15, serialized by a mkdir lock beside the DB (`.courrier-db.lock`, stale-pid stealing), because launchd fires missed jobs at the same instant on wake.
- **Branding:** `scripts/build-icons.sh` (`assets/*.png` → `assets/build/`), `scripts/apply-branding.sh` (idempotent, brands the installed app), and `scripts/upgrade.sh` brands fresh installs. Roll back with `scripts/rollback.sh --backup <pre-brand tarball>` or `--vanilla`.
- In progress per git log: `plugin/courrier-dragout` (drag an email to Finder, WIP).

### Mailspring plugin gotchas
- `AppEnv` is a window global, not part of `mailspring-exports`.
- Plugins can't require `@electron/remote` **directly** — `src/app-env.js:35` registers only `<resourcePath>/src/global`, so Node's walk-up from `~/Library/.../packages` never reaches the bundle's `node_modules`. In-asar code gets away with the bare require because it lives inside the bundle. Resolve it explicitly instead: see `plugin/courrier-dragout/lib/app-require.js` (`require.resolve(name, { paths: [resourcePath/node_modules] })`). This was the root cause of the Storage tab's native dialog silently doing nothing.
- `DatabaseStore._query(sql, [])` works for raw SQL.
- `unregisterPreferencesTab` matches on `tabId` (the category mapper's `.sectionId` is a bug).
- Plain `React.createElement` (no JSX) loads most reliably.
- The Storage tab icon lives inside the asar (`static/images/preferences/tabs/`), because `RetinaImg` only resolves app static images.

### Ideas not started
- Server-side IMAP search of evicted mail via a SearchBarResults-role plugin (the user's "option 4"). The user likes Outlook for Mac's attachment-content search as the reference.

### Where things live
- Design specs and plans: `docs/superpowers/specs/`, `docs/superpowers/plans/`.
- Pre-change app backups: `.backups/`.
