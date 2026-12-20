# Changelog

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
