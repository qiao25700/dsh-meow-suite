# meow-memory-plus · detail

## Why it exists

Agents forget between sessions. Long-lived projects need facts that survive restarts: how a machine is configured,
which decisions were already made and why, which mistakes were already made once. `meow-memory-plus` keeps that
knowledge in seven layers inside the workspace, injects a small slice at the right moment, and consolidates the rest
when the window is idle.

## What changed against upstream

Upstream `meow-memory` already had the seven layers, the injection pipeline and dream consolidation. This fork fixes
four problems found while running it on a real 1,400-entry database:

1. **Ranking** — the recency factor was multiplied into the raw score, so a stale memory could win against a fresh one
   as long as its keywords matched. Now recency only re-weights below a relevance cut.
2. **Admission** — single-character or incidental matches were injected. Now a hit must show two keyword hits, one long
   keyword, or an explicit id reference.
3. **Validity** — a row had no notion of "valid since / invalid after", so archived and expiring memories could leak
   into historical views. Every row now carries `valid_from` / `invalid_at`, and `memory_search` accepts `as_of` to
   filter by validity window. Note: updates rewrite the row in place — this is window filtering, not full version
   history.
4. **Writes** — a re-statement bumped `updated_at` and pushed the row to the top of time-ordered views without changing
   anything. Identical writes are now no-ops.

Two smaller additions: expiring memories (`expire_in`) for short-lived state, and an exported RRF helper for blending
ranked lists.

## Data flow and privacy

- Storage: one SQLite file per workspace, `<workspace>/.dsh-meow/memory.db`. Nothing leaves the machine.
- Injection: the first message of a session receives a static snapshot section; later messages receive keyword hits.
- Consolidation: dream runs write back into the same database; the model only sees the memories it is working on.
- Package: code, prompt templates and docs only. No database, no logs, no screenshots, no user identifiers.

## Configuration

Every key has a safe default and upstream-compatible name. The Config schema is what DSH renders in the settings page,
so a server-only bundle still gets a settings surface.

## Known limits (shortcuts)

- `shortcut: keyword-only retrieval`, no embeddings — works for CJK word splits and proper nouns, weaker on paraphrase;
  upgrade when a local embedding model is available.
- `shortcut: single-file SQLite per workspace`, no cross-workspace index; upgrade when memories must be shared between
  projects.
- `shortcut: no web client shipped`, the star map is a separate package (`meow-starmap`).
