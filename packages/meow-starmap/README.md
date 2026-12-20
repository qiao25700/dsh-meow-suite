# meow-starmap

A star-map view for [meow-memory](../meow-memory-plus) databases inside DeepSeek Harness: every memory becomes a star,
layers become galaxies, projects become constellations.

## What it shows

- Layers (`soul`, `user`, `project`, `fact`, `lesson`, `topic`, `rules`) as separate galaxies.
- Projects as constellations inside their layer.
- Age and importance drive star size and brightness; recently updated memories pulse.
- Click a star to read the memory; search across the whole database from one box.
- A refresh button re-reads the SQLite database without restarting DSH.

## Data source

The plugin reads `memory.db` from the workspace directly, in read-only queries. Candidate databases are:

1. `config.dbPath`, if set;
2. `MEOW_MEMORY_DB` / `DSH_MEOW_DB` environment variables;
3. `<cwd>/.dsh-meow/memory.db`, `~/.dsh-meow/memory.db`, `~/.dsh/**/.dsh-meow/memory.db`;
4. extra roots from `MEOW_STARMAP_ROOTS` (separator: the platform path delimiter).

The largest candidate wins, because the largest database is the one with the most memories.

No memory content is uploaded anywhere: the page is served by your own DSH web server and reads your own file.

## Install

```bash
dsh plugin --profile <profile> add meow-starmap
```

Restart DSH, then open the star-map tab in the sidebar.

## Limits (shortcuts)

- `shortcut: 2D star field`, the upstream 3D character scene is not included; the centre is a procedural orb.
- `shortcut: read-only`, editing memories from the map is not supported — use the memory tools.
