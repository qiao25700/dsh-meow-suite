# market/

How the suite reaches the DSH plugin market.

## Format 1 index

`plugins.json` is a **format 1** market index (the schema `@deepseek-ai/dsh-plugin-market` reads): a
`title`/`description`/`metadata` header plus a `plugins` array of entries, each with `name`, `title`,
`description`, `repository`, `metadata` (category, keywords, labels) and `versions`.

Generate it after committing, so the `git` source carries the real 40-character commit:

```bash
node scripts/market-index.mjs <owner/repo>     # -> market/plugins.json
```

`plugins.json` here is generated for `qiao25700/dsh-meow-suite`; regenerate it whenever you publish from another
repository, because the `source.commit` of each version is checked out by hash.

Live index (paste this URL into the DSH market's index setting):

```text
https://raw.githubusercontent.com/qiao25700/dsh-meow-suite/main/market/plugins.json
```

## Two routes into user hands

1. **npm name** — the simplest: publish `meow-memory-plus` and `meow-starmap`, and a market entry can point at
   `source.type: "npm"` with just the version. Users get updates through normal npm releases.
2. **git** — point `source` at this repository with `commit` + `path` (the package subdirectory). This is what
   format 1 supports and what the checked-in index uses.

## Community list

The community market (`dshmarket`) builds its search index from the curated list in
[`awesome-dsh-plugin/awesome-dsh-plugin`](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin): add a row for
this repository there (pull request), and the next index build will pick it up. Field names and the exact row
format live in that repository's contribution guide — follow it rather than guessing.

## Before every publish

```bash
node scripts/audit.mjs                       # no databases, screenshots, local paths, secrets
cd packages/meow-memory-plus && npm run build && npm test
cd ../meow-starmap && npm pack --dry-run     # check the tarball contents
```

An `npm pack --dry-run` tarball should contain only `index.js`, `client.js`, `locale/`, `assets/`, `docs/`, icons,
manifest and READMEs — never a `memory.db`, a screenshot or a session log.
