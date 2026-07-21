# Courrier — Search Rebuild Design

- **Date:** 2026-07-21
- **Status:** Approved — decisions locked (see §12)
- **Author:** Yassine (with Claude Code)
- **Project:** `Courrier` (this repo)

## 1. Context — what we're actually working on

Despite the name and the "email client" framing, **this repo is not an email client codebase.** It is a
patch-management toolkit for **Mailspring** (`Foundry376/Mailspring`), the open-source Electron mail client
installed at `/Applications/Mailspring.app`. The repo currently does two things:

1. Applies three text patches to Mailspring's unpacked `app.asar` to unlock Pro features for free.
2. Auto-reapplies those patches whenever Mailspring auto-updates (a `launchd` daemon + `upgrade.sh`).

The mail — and the search we are unhappy with — lives inside Mailspring's local SQLite database at
`~/Library/Application Support/Mailspring/edgehill.db`.

### 1.1 Measured diagnosis (on the real mailbox, 2026-07-21)

| # | Root cause | Evidence |
|---|---|---|
| 1 | ~42% of emails have **no body stored locally** (Mailspring fetches bodies lazily) | 1,127 messages, 727 bodies → **476 messages unsearchable by content** |
| 2 | The search index is **heavily under-filled** | Indexed body averages 3,739 chars vs 22,647 chars of real body; 162 threads have empty indexed body |
| 3 | Index is **thread-level, not message-level** | 718 index rows cover 1,127 messages → replies inside threads are collapsed/lost |
| 4 | **English-only tokenizer** (`porter unicode61`) | Porter stemming is English-only; hurts French and mishandles accents |
| 5 | **No word-variant / fuzzy matching** | FTS5 needs whole-word or `prefix*` matches; "invoic" won't find "invoice" |

### 1.2 Search internals (verified)

- Search is an FTS5 virtual table: `ThreadSearch USING fts5(tokenize='porter unicode61', content_id UNINDEXED, subject, to_, from_, categories, body)`.
- **No SQL triggers** populate it — `mailsync` (the native C++ binary) writes it directly against that fixed column list.
- `mailsync` marks each thread with `Thread.isSearchIndexed`; it only indexes threads where the flag is `0` and skips already-indexed threads. So rows we rebuild are **not** clobbered on the next sync.
- Result linking: `ThreadSearch.rowid == Thread.rowid` **and** `ThreadSearch.content_id == Thread.id` for all rows. Both must be preserved on rebuild.
- `MessageBody.value` is **HTML** and must be stripped to plain text before indexing.
- `Thread.participants` is unreliable/empty; participant names + addresses come from each `Message.data` JSON.
- Attachment filenames live in the `File` table (`filename`) and in message JSON; they are **not** indexed today.

## 2. Goals and non-goals

### Goals
- Make Mailspring's **native search bar** actually find emails: by body keyword, by old/archived content, by sender/recipient, and by attachment.
- Support **English and French** correspondence (accent-folding; word-variant matching).
- Keep everything **isolated** from the Pro-unlock patches and from Mailspring's UI, so neither endangers the other and a Mailspring change can't silently undo it.
- **Stabilize the base** by pinning the Mailspring version (disable auto-update), so our index and patches are not wiped by background updates.

### Non-goals / scope boundary
- **"Rebuild from scratch" means** restructuring this `Courrier` repo from a loose patch folder into a coherent, version-pinned, search-first Mailspring distribution branded "Courrier" — **not** writing a new email client from zero. A from-zero rewrite would discard the very features we want to keep. *(Confirmed by user, 2026-07-21.)*
- No changes to how Mailspring sends/receives mail, renders threads, or manages accounts.
- No cloud services, no external search engine; the index stays inside SQLite at current mailbox scale (~1k messages).

## 3. Chosen approach — in-place index rebuild

Rebuild Mailspring's own `ThreadSearch` from the full local data, with a French-friendly tokenizer and richer
content, **keeping the exact same table shape** so the native search bar transparently benefits and `mailsync`
keeps working. A small JS patch improves word-variant recall. A nightly job keeps it fresh. This was chosen over
an external companion app (more isolated but a separate UI) and over JS-only patches (can't reach the tokenizer or
body coverage). Trade-off accepted: the DB is owned by `mailsync`, so all DB work runs behind a strict safety
envelope (§8) and is periodically re-asserted (§4.4).

## 4. Components

Each component has a single purpose, a defined interface, and explicit dependencies.

### 4.1 `reindex` — core reindexer
- **Purpose:** rebuild `ThreadSearch` from full local data.
- **Behavior:**
  - Recreate `ThreadSearch` with `tokenize='porter unicode61 remove_diacritics 2'` — keeps English stemming, adds full accent-folding for French (café = cafe). **Same columns**, same order.
  - For each thread, insert one FTS row with `rowid = Thread.rowid` and `content_id = Thread.id`, containing:
    - `subject`: thread subject.
    - `body`: **every** message's HTML-stripped body concatenated (fixes truncation + thread-collapse), plus **attachment filenames** for the thread appended.
    - `from_` / `to_`: all participants as **both display name and full email address**, parsed from each `Message.data` JSON.
    - `categories`: existing category/label text.
  - Whole rebuild in one transaction; idempotent (safe to re-run).
- **Interface:** `reindex(dbPath)` → writes index, returns counts + verification result.
- **Depends on:** a quiesced DB (Mailspring not running), `MessageBody`, `Message`, `Thread`, `File`.

### 4.2 `safe-db.sh` — safety envelope
- **Purpose:** never let a rebuild corrupt the live DB.
- **Behavior:** quit Mailspring + mailsync → `PRAGMA wal_checkpoint(TRUNCATE)` → back up `edgehill.db` (+ `-wal`, `-shm`) to `.backups/` (keep last 3, mirroring `upgrade.sh`) → run `reindex` → verify (`PRAGMA integrity_check`, FTS row count == thread count, golden queries return expected threads) → relaunch Mailspring. On any failure: stop, restore from backup, report.
- **Interface:** `./scripts/safe-db.sh reindex` and `./scripts/safe-db.sh rollback`.
- **Depends on:** `reindex`, existing backup/rollback conventions.

### 4.3 `search-query` JS patch (the one `app.asar` touch)
- **Purpose:** word-variant recall for EN + FR (e.g., `facture` → `factures`, `invoice` → `invoicing`).
- **Behavior:** patch Mailspring's search-query builder so free-text terms get a trailing prefix wildcard when appropriate, without breaking column filters (`from:`, `subject:`) or quoted phrases.
- **Interface:** a new `patches/*.patch`, applied by the existing `upgrade.sh` loop; reversible.
- **Depends on:** the repo's existing "add a patch" workflow (extract vanilla asar, edit, `diff -u`). Exact file/lines pinned during implementation.

### 4.4 Nightly reindex daemon
- **Purpose:** keep search good as new mail arrives and re-assert the tokenizer after a (now manual) upgrade.
- **Behavior:** a `launchd` job (same pattern as the existing auto-reapply daemon) runs `safe-db.sh reindex` nightly.
- **Interface:** `launchd/com.courrier.reindex.plist` + enable/disable scripts.
- **Depends on:** `safe-db.sh`.

### 4.5 Version pinning (disable Mailspring auto-update)
- **Purpose:** stop Mailspring from silently updating itself and wiping the index/patches.
- **Behavior:** disable Mailspring's Squirrel/Electron auto-updater (patch and/or config). Upgrades become **explicit** via `./scripts/upgrade.sh <version>`. The existing **auto-reapply daemon is retired** (confirmed — its reason for existing, reacting to auto-updates, is gone; user also reports it may never have worked, so implementation verifies the `launchd` job is actually unloaded and removed rather than assuming); `disable-auto-reapply.sh` already exists to turn it off.
- **Interface:** a patch/config toggle + updated docs; `upgrade.sh` remains the sole upgrade path.

### 4.6 Branding → "Courrier"
- **Purpose:** identity matches the project name, in the repo **and** in the installed app.
- **Behavior:**
  - Repo-level: rename in `README.md` / `package.json`.
  - App-level (confirmed): cosmetic patch(es) so the installed app shows "Courrier" — window title / menu bar app name, About box, and the app bundle's display name (`Info.plist` `CFBundleName` / `CFBundleDisplayName`, plus the product-name string(s) Mailspring renders in-app). Reversible; applied through the patch workflow. Exact files pinned during implementation.

### 4.7 `backfill-bodies` — IMAP body backfill (Phase 2, opt-in)
- **Purpose:** give the 476 bodyless emails real content so they become body-searchable.
- **Behavior:** for messages missing from `MessageBody`, fetch raw bodies over IMAP using the account's own settings, insert into `MessageBody`, then reindex. Isolated; the only component touching network/credentials; user approves before it runs.
- **Interface:** `./scripts/backfill-bodies.js` behind `safe-db.sh`.
- **Note:** even without it, Phase 1 makes those 476 findable by sender/subject/date immediately — just not by body keyword.

## 5. Data flow

```
Mailspring (mailsync) ──writes──> edgehill.db (Message, MessageBody[HTML], Thread, File)
                                        │
                          safe-db.sh (quit, backup, verify)
                                        │
                                     reindex ──rebuilds──> ThreadSearch (full body + participants + attachments,
                                        │                                  porter+unicode61+remove_diacritics2,
                                        │                                  rowid/content_id preserved)
                                        ▼
              Mailspring native search bar ──MATCH──> ThreadSearch ──content_id──> Thread (results link correctly)
                        ▲
             search-query patch adds prefix wildcards to free-text terms
```

## 6. Key technical decisions

- **Tokenizer:** `porter unicode61 remove_diacritics 2`. Minimal change from current; preserves English stemming/recall, adds French accent-folding. (Stock SQLite has no French stemmer; word-variant recall for French is recovered via the §4.3 prefix patch, which applies to both languages.)
- **Preserve `rowid` and `content_id`** exactly (= `Thread.rowid` / `Thread.id`) so Mailspring's result-linking JOIN still resolves.
- **Same column set** so `mailsync`'s native writes for new threads keep working.
- **HTML-strip** `MessageBody.value` before indexing; concatenate all messages per thread.
- **Participants** parsed from `Message.data` JSON (name + address); **attachments** from `File.filename`.
- **`isSearchIndexed` interaction:** existing threads (flag=1) are skipped by `mailsync`, so our rebuilt rows persist; new threads (flag=0) get `mailsync`'s basic index and are upgraded on the next nightly reindex.

## 7. Error handling

- Refuse to touch the DB while Mailspring/mailsync are running; quit them first, verify they're down.
- Every run is backed up first and reversible via `rollback`.
- Post-rebuild verification gate: `integrity_check` must pass, FTS row count must equal thread count, and the golden queries must return their expected threads — otherwise auto-restore and report.
- Idempotent: a re-run reproduces the same index.

## 8. Safety model (why in-place is acceptable here)

The DB is owned by a native process, so: (a) all writes happen offline behind `safe-db.sh`; (b) the schema shape
is preserved so ongoing native writes stay valid; (c) the nightly job re-asserts state; (d) version pinning
removes the biggest source of surprise (auto-updates). Backups + rollback bound the worst case to "restore last
good DB."

## 9. Testing

- Run `reindex` against a **copy** of `edgehill.db` (never the live file in tests).
- Assertions: `integrity_check` passes; FTS row count == thread count; `rowid`/`content_id` preserved.
- **Golden queries** — each fails today, must pass after rebuild:
  1. A French accented word (e.g., `règlement`) matches a French email.
  2. A sender's full email address matches their thread.
  3. An attachment filename (e.g., `facture.pdf`) matches the email that carried it.
  4. A keyword buried deep in a long multi-message thread matches that thread.
  5. A word-variant (`facture` finding `factures`) matches, validating the §4.3 patch.

## 10. Phasing

- **Phase 0 — Stabilize:** disable auto-update, retire auto-reapply daemon, light "Courrier" rebrand.
- **Phase 1 — Search rebuild (core value):** `reindex`, `safe-db.sh`, `search-query` patch, nightly daemon, golden-query tests.
- **Phase 2 — Body backfill (opt-in):** `backfill-bodies` over IMAP; run on explicit approval.

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Corruption from writing a live DB | Quit processes, checkpoint, back up, verify, rollback |
| Manual `upgrade.sh` migrates schema and recreates `ThreadSearch` with porter | Nightly reindex re-asserts tokenizer + content after any upgrade |
| JS search-query patch drifts on upgrade | Same patch workflow + reapply step already exist; patch is small and reversible |
| Disabling auto-update leaves us on an old Mailspring | Upgrades remain available and explicit via `upgrade.sh <version>` |
| IMAP backfill credential/network handling | Isolated to Phase 2, opt-in, user-approved before running |

## 12. Confirmed decisions (user, 2026-07-21)

1. **"Rebuild from scratch"** = restructure this repo into a version-pinned, search-first Mailspring distribution
   called Courrier — *not* a from-zero client rewrite. **Confirmed.**
2. **Branding depth** = repo/docs rename **and** rename the installed app (menu bar, About box, bundle name) to
   "Courrier". **Confirmed** (§4.6 updated).
3. **Retire the auto-reapply daemon** now that auto-update is disabled. **Confirmed**; also verify it is actually
   unloaded (user suspects it wasn't running).
