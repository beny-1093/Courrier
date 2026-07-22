# Attachment-Content Search (Phase 3) — Design

**Status:** Approved (user: build PDF + Office + text).
**Target:** the live Mailspring, via the existing offline `safe-db.sh reindex` (backed up, verified, reversible).

## 1. Goal

Index the **text inside document attachments** (PDF, Office, text) so a word that appears only in an attachment finds the email — matching Outlook's Spotlight behavior. The reindexer already appends attachment *filenames* to each thread's search row; Phase 3 also appends the extracted *contents*.

## 2. Ground truth (verified on this machine)

- Attachments are already downloaded locally: `~/Library/Application Support/Mailspring/files/`, 452 MB, incl. **147 PDFs + 67 Office docs** worth extracting (the rest are inline images — skipped).
- **File→path mapping** (`attachment-store.js:239-240`): `const id = file.id.toLowerCase(); files/<id[0:2]>/<id[2:4]>/<id>/<safeDisplayName>`. So: lowercase the `File.id`, and the attachment is the single file in `files/<lc0:2>/<lc2:4>/<lc>/`.
- Tools present: `pdftotext` (poppler), `textutil`, `unzip`, `python3`. Verified: `pdftotext` and `textutil`/`unzip-XML` extract clean text from real PDFs/docx.
- The reindexer reads each message's `data.files[]` = `{ id, filename, contentType }` — enough to resolve + extract.

## 3. Architecture

```
safe-db.sh reindex → reindex.js (per message):
   for each file in Message.data.files[]:
     if document type & local file exists → extract text (capped) → collect
   attach the message's extracted text → buildThreadContent appends it to the index body
```

Pure/deterministic parts are unit-tested; the subprocess extraction is integration-tested on fixtures + verified on the real mailbox.

## 4. Components

### 4.1 `src/reindex/resolve-attachment.js`
- `attachmentDir(fileId)` → `<lc[0:2]>/<lc[2:4]>/<lc>` (pure, tested).
- `resolveFilePath(fileId, filesDir)` → absolute path of the single file in that dir, or `null` if absent (fs; tested with a fake files dir).

### 4.2 `src/reindex/extract-attachment.js`
- `extractorFor(filename)` → `'pdf' | 'office-xml' | 'text' | null` by extension (pure, tested). Types: pdf→pdf; docx/doc/rtf/html/odt→office (textutil); xlsx/pptx→office-xml (unzip); txt/csv/md→text; everything else (png/jpg/zip/…) → null (skip).
- `extractText(filePath, filename, { maxBytes = 32768 })` → plain text (subprocess/fs), capped, whitespace-collapsed, `''` on any failure (never throws). PDF→`pdftotext -q -enc UTF-8 <f> -`; docx/doc/rtf/html→`textutil -convert txt -stdout`; xlsx/pptx→`unzip -p` the text XML parts + strip tags; txt/csv/md→read.

### 4.3 `src/reindex/reindex.js` (extend)
- After loading each message's parsed data + body, resolve+extract each document attachment (guarded, best-effort), and set `msg.attachmentText` = joined extracted text (capped per message). Add a stat `attachmentsIndexed`.

### 4.4 `src/reindex/build-content.js` (extend)
- Append `m.attachmentText` (when present) to `bodyParts`, alongside the existing filename/contentType tokens.

## 5. Safety, performance, error handling

- Runs only inside the offline `safe-db.sh reindex` (Mailspring quit, DB backed up, verified, rollback on failure) — no live-app change.
- Extraction is best-effort: a failing/corrupt/missing attachment yields `''`, never aborts the reindex.
- ~214 documents × a subprocess each is a one-time offline cost (seconds–low minutes); capped at 32 KB/file so the index doesn't bloat.
- No network, no writes outside the reindex transaction.

## 6. Testing

- **Unit (node:test):** `attachmentDir`/`extractorFor` (pure); `resolveFilePath` against a fake files dir; `extractText` on committed tiny fixtures (a `.txt`, a `.csv`, and a small generated `.pdf`/`.docx` if the tools are present, else those assertions are skipped).
- **Integration:** the fixture DB gains a message whose attachment's extracted text becomes searchable after reindex.
- **Manual acceptance (live Mailspring):** reindex, then search a word known to exist only *inside* a PDF/contract (e.g. a term from `pdftotext` of one of your PDFs) → the email surfaces.

## 7. Sequence

Plan → build (extraction TDD; integrate into reindexer) → reindex the live Mailspring → confirm attachment-content is searchable. This completes the Outlook-parity search roadmap (full bodies via Phase 2 + attachment contents via Phase 3).
