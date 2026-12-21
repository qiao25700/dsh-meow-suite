# Meow Memory Suite

Two DeepSeek Harness plugins that work together:

| package | what it does |
| --- | --- |
| [`packages/meow-memory-plus`](packages/meow-memory-plus) | Cross-session memory engine: seven layers in SQLite, first-turn snapshot injection, per-message keyword hits, validity windows, expiring memories, write triage and dream consolidation. Fork of [`meow-memory`](https://github.com/Phant0Meow/dsh-meow-memory) 0.35.0 with retrieval and write-path fixes. |
| [`packages/meow-starmap`](packages/meow-starmap) | Star-map view of that database: layers become galaxies, projects constellations, recent memories glow. Read-only, no data leaves the machine. |

## Install

```bash
npm pack --workspace meow-memory-plus   # or: cd packages/meow-memory-plus && npm pack
dsh plugin --profile <profile> add ./packages/meow-memory-plus/meow-memory-plus-0.1.1.tgz
dsh plugin --profile <profile> add ./packages/meow-starmap/meow-starmap-0.1.0.tgz
```

Or, once published, straight from npm by name. Restart DSH afterwards.

## Privacy

This repository contains **code, prompt templates and docs only**:

- no memory database, no session logs, no screenshots, no user identifiers;
- `memory.db` is created at runtime inside each workspace and never packed — `.gitignore` and
  `scripts/audit.mjs` enforce that;
- the star map reads the database locally and renders it in your own DSH web UI.

Run `node scripts/audit.mjs` before every publish; it fails on database files, screenshots, absolute local paths and
secret-shaped strings.

## Publish

```bash
node scripts/audit.mjs
cd packages/meow-memory-plus && npm run build && npm test && cd ../..
git commit -am "release"
node scripts/market-index.mjs <owner/repo>   # writes market/plugins.json for the DSH plugin market
```

Then push the repository and add the entry to the market's curated list (see `market/README.md`).

## License

MIT. Upstream `meow-memory` copyright Phant0Meow and contributors; the star-map view descends from the same project.