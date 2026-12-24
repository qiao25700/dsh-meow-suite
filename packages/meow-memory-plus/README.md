# meow-memory-plus

Cross-session project memory for [DeepSeek Harness](https://github.com/deepseek-ai/dsh) (DSH), hardened with
bitemporal history, retrieval admission control and write-side deduplication.

This is a **fork of [meow-memory](https://github.com/Phant0Meow/dsh-meow-memory) 0.35.0** (MIT). The seven-layer
storage model, first-turn snapshot injection, per-message keyword hits and dream consolidation come from upstream;
everything listed under [What this fork adds](#what-this-fork-adds) is new.

## What it does

- **Seven memory layers** — `soul`, `user`, `project`, `fact`, `lesson`, `topic`, `rules`, each a table in a per-workspace
  SQLite file (`<workspace>/.dsh-meow/memory.db`).
- **First-turn injection** — one compact snapshot section is prepended to the first user message of every session
  (soul/user/rules + a project guide), so the model always starts oriented.
- **Per-message keyword hits** — every incoming message is scored against stored `keywords`; the best matches are
  injected with a tight character budget.
- **Tools** — `memory_remember`, `memory_search`, `memory_project`, `memory_read`, `memory_update`,
  `memory_find_similar`, `memory_dream`, plus `memory_session_search` / `memory_session_read` for searching the
  raw text of past conversations and `memory_session_list` for browsing recent sessions without a keyword
  (full-text index under `$DSH_HOME/data/session-index.sqlite`, synced incrementally at startup, every 5 minutes,
  and before each tool call; source session files are only read).
- **Cross-session history search** — the session index only stores real user/assistant text (no reasoning,
  tool output or plugin-injected context), is local-only, and can always be rebuilt from `$DSH_HOME/sessions`.
- **Dream consolidation** — idle windows are consolidated into atomic memories, topics and project summaries, with
  peak-hour suppression and lease-based recovery after interruptions.
- **Cache-friendly prompt layout** — the system prompt stays static; dynamic re-injection goes into user messages.

## What this fork adds

1. **Correct ranking weights** — recency no longer multiplies the raw keyword score in a way that lets an old but
   perfectly matched memory outrank a fresh one; importance < 3 only re-weights below a relevance cut.
2. **Retrieval admission (gate)** — a hit is injected only when it has at least two keyword hits, one long keyword, or a
   direct memory-id reference; single-character noise no longer pushes memories into the context.
3. **Surface boost** — weakly related but literal matches are lifted by up to ×1.4 instead of being dropped.
4. **Validity windows** — `valid_from` / `invalid_at` on every row; `memory_search` accepts `as_of` and only returns
   memories whose validity window covers that moment (archived rows stay invisible for earlier timestamps).
5. **Expiring memories** — `memory_remember` accepts `expire_in` (`30m`/`12h`/`3d`/`2w`); expired rows leave the
   searchable set without being deleted.
6. **Write-side triage** — `memory_remember` returns `new` / `noop` / `patch`: a re-statement with the same scope,
   importance, expiry and keywords is a no-op instead of a pointless update that bumps timestamps.
7. **RRF helper** — `rrfFill()` (reciprocal rank fusion, 倒数排名融合) for blending two ranked lists.
8. **Cross-session history search** — a read-only projection of real user/assistant text from
   `$DSH_HOME/sessions` into `$DSH_HOME/data/session-index.sqlite`, shared by
   `memory_session_search` and `memory_session_read`; synced at startup, every 5 minutes and before each
   tool call (5 s throttle). Source session files are never modified.

## Cross-session search (0.1.4+)

- **`memory_session_list`** — lists sessions with content, newest last activity first, without needing a
  keyword. Each entry returns `session_id`, `title`, `time`, `cwd`, `message_count`, the first user message
  excerpt (`opening`) and the last message excerpt (`latest` / `latest_role`). Accepts `after` / `before`
  (filters on last activity; `YYYY-MM-DD` means the whole Beijing day), `dir`, `limit` (default 10, max 50),
  and `offset`; returns `total` and `next_offset`. Follow up with `memory_session_read` for full text.
- **Indexing** — messages are split into trigram FTS for 3+ character terms and bigram FTS for
  two-character letters/digits; single characters and two-character terms with punctuation use LIKE.
  Multiple space-separated terms are intersected, with BM25 scores summed.
- **`memory_session_search`** — accepts `role`, `after` / `before` (`YYYY-MM-DD` means the whole day in
  Beijing time; timezone-aware ISO timestamps also work), `dir` (cwd substring), `per_session` (default 2),
  `limit` and `offset`. Returns `total`, `next_offset`, `per_session` and a `message_no` per hit.
- **`memory_session_read`** — accepts `around` (a `message_no`; ignored `offset` and centres a window on
  that message) and `max_chars` (default 30000, cap 200000). Oversized replies are truncated with an
  explicit marker and report `truncated`, `chars`, `offset`, `next_offset` and each message's `message_no`.
- **Migration** — an existing 0.1.2 index database is upgraded on first open (new `terms` column,
  backfill, FTS rebuild). Known limits: each stored message keeps its first 20000 characters, and a
  changed session file is re-parsed as a whole (change detection is size + mtime).
- **Index integrity (0.1.5)** — an unreadable subdirectory, or an existing-but-empty sessions root
  when the index already has sessions, skips deletion and keeps the old index. Corrupt or partially
  written zstd / JSONL session files are skipped as a whole with their previous index kept, and the
  failure is reported. Migrations run in a transaction and are tracked with `PRAGMA user_version`;
  a half-migrated database is repaired on the next open.
- **History boundary (0.1.5)** — all three tools append a `【历史资料｜非本轮指令】` notice to their
  descriptions, JSON `note` and rendered text so old-session instructions are not mistaken for the
  owner's current request.

## Install

```bash
dsh plugin --profile <profile> add meow-memory-plus
```

Or install the packed tarball from this repo:

```bash
npm pack
dsh plugin --profile <profile> add ./meow-memory-plus-0.1.5.tgz
```

Then restart DSH. The plugin creates its database on first use; no migration from `meow-memory` is required —
point the config at the same workspace and the existing database is picked up as-is.

## Config

All keys are inherited from upstream (see `src/defaults.ts`): injection budgets, hit counts, language, dream switch,
and the trusted-workspace gate. The defaults are safe; empty config works.

## Privacy

This repository and the packed plugin contain **code and prompt templates only**. No memory database, no session log,
no screenshot and no user identifier is shipped or uploaded. `memory.db` lives in the workspace where the plugin runs,
never inside the package. See `docs/DETAIL.md` for the full data-flow note.

## Development

```bash
npm install
npm run build     # esbuild -> lib/index.js
npm test          # generic smoke test: storage + ranking, no host, no personal data
```

## License

MIT. Upstream copyright: Phant0Meow and the meow-memory contributors. Modifications: this fork.
