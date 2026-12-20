# meow-starmap · detail

## What it is

A single-page visualisation of a memory database. It answers one question fast: *what does this agent actually
remember, and how is it distributed?* Galaxies show the layer balance, constellations show which projects carry
knowledge, and star brightness shows what was touched recently.

## How it reads data

- One SQLite file, opened read-only per request; no writes, no schema migrations.
- Candidates come from config, environment variables and a bounded scan of the workspace and DSH home.
- The largest database wins (log-scaling would mislead: an empty file is not "the current one").
- The browser never receives the raw database; the server answers small JSON queries (galaxies, stars, one memory
  body, search hits).

## Visual model

- Layer → galaxy (fixed palette per layer).
- Project → constellation inside the galaxy.
- Importance → star radius; recency → glow.
- Search → highlights matching stars and dims the rest.

## Privacy note

The plugin ships no data. It reads a file that already exists on the machine and renders it in the local web UI. No
telemetry, no remote fetch: all assets are served from the plugin's own `assets` directory.

## Known limits

- `shortcut: 2D only`, no 3D scene; upgrade when a generic 3D renderer is worth the bundle size.
- `shortcut: one database at a time`, no multi-workspace comparison; upgrade when people run several workspaces.
