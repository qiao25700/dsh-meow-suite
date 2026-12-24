# Changelog

## 0.1.2

### Cross-session history

- Added a read-only session index (`src/session-index.ts`): scans `$DSH_HOME/sessions` session files
  and indexes only real user/assistant text into `$DSH_HOME/data/session-index.sqlite` (SQLite FTS5
  trigram), sharing the schema/database with `bin/session-index.mjs`.
- Two tools registered by the existing plugin: `memory_session_search` (keyword full-text search,
  optional role filter) and `memory_session_read` (read an indexed session by id prefix, paged).
- Sync is automatic: an incremental sync is kicked off right after startup and repeated every
  5 minutes; both tools also refresh the index before querying (5 s throttle). No manual sync is
  required after new sessions are created. Incremental sync skips unchanged files by size + mtime.
- Safety: source session files are only read; a missing/unreadable sessions root keeps the old
  index instead of deleting rows. Timers are cleaned through `ctx.effect` and `dispose`.
- Tests: `tests/session-index.test.mjs` covers filtering, incremental sync/removal, search
  (FTS + short-term LIKE fallback), read/pagination, the missing-root guard and tool execution.

## 0.1.1

### Writes

- Synonym merge (Mem0-style, `src/dedup.ts`): three-way OR criteria replace the old bigram-Jaccard
  threshold, which never matched Chinese paraphrases on real data (max 0.478). A pair counts as the
  same fact at (cos >= 0.55 and keyword overlap >= 3), (cos >= 0.72 and one-way coverage >= 0.6),
  or (one-way coverage >= 0.78).
- Merging no longer glues paraphrases together: a rewrite that repeats the old row keeps the fuller
  original; only genuinely new facts are appended (`；另：`) and capped at 700 characters.
- Cross-project rows are never merged (`project` is an ownership tag, not a topic).
- Merged rows take the union of both keyword lists (case-insensitive, max 13).

### Packaging

- `lib/dedup.js` ships as a second entry so tests import the real functions.
- `tests/dupmerge.test.mjs` covers the criteria, merge semantics and keyword union;
  `npm test` builds and runs it together with the smoke test.

## 0.1.0

Fork of `meow-memory` 0.35.0.

### Retrieval

- Recency weighting no longer multiplies the raw keyword score for high-importance rows; it only applies below the
  relevance cut (importance < 3 and raw < 0.85 × max).
- Added retrieval admission: a hit needs ≥ 2 keyword hits, one long keyword, or a direct memory-id reference.
- Added surface boost (up to ×1.4) for literal-but-weak matches.
- Exported `rrfFill()` for reciprocal rank fusion of two ranked lists.

### Writes

- `memory_remember` now reports `new` / `noop` / `patch`; an identical write is a no-op instead of an update.
- `memory_remember` accepts `expire_in` (`30m`, `12h`, `3d`, `2w`); expired rows leave the searchable set.
- Added `valid_from` / `invalid_at` validity windows to every layer table, filled on insert/update.
- `memory_search` accepts `as_of` for point-in-time queries (rows are filtered by validity window, not by version).

### Packaging

- Standalone publishable bundle: `dsh.bundle.patch`, `files`, prompts, icon, docs, generic smoke test.
- No web client is shipped; the settings surface is derived from the Config schema.
