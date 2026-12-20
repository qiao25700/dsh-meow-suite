// Generic smoke test: no personal data, no DSH host required.
// Bundles the pure modules with esbuild, then exercises storage + ranking.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'meow-memory-plus-test-'));
const bundle = join(dir, 'entry.mjs');

await build({
  entryPoints: ['tests/entry.ts'],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'error'
});

const M = await import(pathToFileURL(bundle).href);
const dbPath = join(dir, '.dsh-meow', 'memory.db');

// --- storage ---
const db = new M.MemoryDb(dbPath);
const inserted = db.insert({ level: 'fact', content: '测试条目：蓝鲸每天吃四吨磷虾', keywords: ['蓝鲸', '磷虾'], project: 'demo' });
const id = inserted.id;
const found = db.findById(id);
const row = found.row;
assert.equal(row.content, '测试条目：蓝鲸每天吃四吨磷虾');

assert.equal(db.listAsOf('fact', Date.now() - 60_000).length, 0, 'as_of before creation must be empty');
assert.equal(db.listAsOf('fact', Date.now() + 1_000).length, 1, 'as_of after creation must see the row');

db.update('fact', id, { content: '测试条目：蓝鲸每天吃四吨磷虾（已修订）' });
assert.ok(db.findById(id).row.content.includes('已修订'), 'update rewrites the row');

const expired = db.insert({
  level: 'fact',
  content: '测试条目：三秒后过期',
  keywords: ['过期'],
  project: 'demo',
  expire_at: Date.now() + 3_000
}).id;
assert.ok(db.listSearchable('fact').some((r) => r.id === expired), 'fresh row is searchable');
const alreadyExpired = db.insert({
  level: 'fact',
  content: '测试条目：已经过期的条目',
  keywords: ['过期'],
  project: 'demo',
  expire_at: Date.now() - 1
}).id;
assert.ok(
  !db.listSearchable('fact').some((r) => r.id === alreadyExpired),
  'expired rows drop out of the searchable set'
);
db.close?.();

// --- ranking ---
const docs = [
  { id: 'a', level: 'fact', content: '改完插件代码怎么让它马上生效', keywords: ['插件', '生效'], importance: 2, updated_at: Date.now() },
  { id: 'b', level: 'lesson', content: '记忆库的数据表都有哪些字段', keywords: ['记忆库', '字段'], importance: 1, updated_at: Date.now() }
];
const hits = M.search('插件代码生效', docs, { k: 2, now: Date.now() });
assert.ok(hits.length > 0 && hits[0].id === 'a', 'BM25 ranks the matching row first');

const sim = M.findSimilar(docs[0].content, docs, 2);
assert.ok(sim.length > 0 && sim[0].id === 'a' && sim[0].similarity >= 0.9, 'findSimilar matches the closest row first');

assert.ok(M.recencyWeight(0) > M.recencyWeight(90 * 86_400_000), 'recency decays with age');

rmSync(dir, { recursive: true, force: true });
console.log('smoke ok');
