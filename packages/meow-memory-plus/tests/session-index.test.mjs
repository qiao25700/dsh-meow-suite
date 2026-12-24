// Session-index tests: pure module + tool execution, no DSH host required.
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'meow-session-index-test-'));
const bundle = join(dir, 'entry.mjs');
let db;

try {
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

  // --- fixtures ---
  const root = join(dir, 'sessions');
  const ws = join(root, 'ws-a', 'session-aaa111');
  mkdirSync(ws, { recursive: true });
  const file = join(ws, 'session.jsonl');
  const baseEvents = [
    { type: 'session', id: 'session-aaa111', cwd: 'D:\\demo', createdAt: 1700000000000 },
    { type: 'session/title', data: { title: '测试会话' } },
    { type: 'user/message', seq: 1, time: 1700000001000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记忆插件能不能自动运行' }] } },
    { type: 'user/message', seq: 2, time: 1700000001500, data: { source: { kind: 'plugin:time-context' }, content: [{ type: 'text', text: '系统注入：记忆插件 现在时间' }] } },
    {
      type: 'assistant/message', seq: 3, time: 1700000002000,
      data: {
        message: {
          content: [
            { type: 'thinking', text: '思考过程里的记忆插件不该被索引' },
            { type: 'text', text: '已经并进 meow-memory-plus 插件，记忆插件会自动同步。' },
            { type: 'tool_use', name: 'bash', input: { command: 'echo 记忆插件' } }
          ]
        }
      }
    },
    { type: 'assistant/message', seq: 4, time: 1700000002500, data: { message: { source: { kind: 'fish-memory' }, content: [{ type: 'text', text: 'fish-memory 注入的记忆插件说明' }] } } },
    { type: 'user/message', seq: 5, time: 1700000003000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '蓝鲸每天吃四吨磷虾' }] } },
    // nested content block with no text (image) must be ignored
    { type: 'user/message', seq: 6, time: 1700000003500, data: { source: { kind: 'user' }, content: [{ type: 'image', url: 'x' }] } }
  ];
  writeFileSync(file, baseEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

  // --- parsing / filtering ---
  const parsed = M.parseSession(baseEvents.map((e) => JSON.stringify(e)).join('\n'));
  assert.equal(parsed.messages.length, 3, 'only 2 user text messages + 1 assistant text message are indexed');
  assert.equal(parsed.meta.id, 'session-aaa111');
  assert.equal(parsed.meta.title, '测试会话');
  assert.ok(parsed.messages.every((m) => !m.text.includes('系统注入') && !m.text.includes('思考过程') && !m.text.includes('fish-memory')));

  // --- first sync / incremental ---
  const dbFile = join(dir, 'data', 'session-index.sqlite');
  db = M.openSessionIndexDb(dbFile);
  const r1 = await M.syncSessionIndex(db, { root, yieldEvery: 1 });
  assert.equal(r1.files, 1);
  assert.equal(r1.indexed, 1);
  assert.equal(r1.messages, 3);
  assert.equal(r1.totalSessions, 1);
  assert.equal(r1.totalMessages, 3);
  const r2 = await M.syncSessionIndex(db, { root });
  assert.equal(r2.skipped, 1, 'unchanged file is skipped by size + mtime');
  assert.equal(r2.messages, 0);
  assert.equal(r2.totalMessages, 3);

  const stats = M.getSessionIndexStats(db);
  assert.equal(stats.sessions, 1);
  assert.equal(stats.messages, 3);
  assert.deepEqual(stats.byRole, { user: 2, assistant: 1 });

  // --- search: FTS trigram for >= 3 chars, LIKE fallback for short terms, role filter ---
  const hits = M.searchMessages(db, { query: '记忆插件' });
  assert.equal(hits.length, 2);
  assert.ok(hits.some((h) => h.role === 'user' && h.snippet.includes('【记忆插件】')));
  const assistantHits = M.searchMessages(db, { query: '记忆插件', role: 'assistant' });
  assert.equal(assistantHits.length, 1);
  assert.equal(assistantHits[0].role, 'assistant');
  const shortHits = M.searchMessages(db, { query: '蓝鲸' });
  assert.equal(shortHits.length, 1, 'two-character query uses LIKE fallback');
  assert.equal(shortHits[0].role, 'user');
  assert.equal(M.searchMessages(db, { query: '记忆插件 同步' }).length, 1, 'space-separated terms are ANDed');
  assert.throws(() => M.searchMessages(db, { query: '   ' }), /查询词不能为空/);

  // --- resolve + read/pagination/role filter ---
  const resolved = M.resolveSession(db, 'aaa111');
  assert.ok(resolved.found, 'session id prefix resolves');
  assert.equal(resolved.found.title, '测试会话');
  const all = M.readMessages(db, resolved.found.key, { limit: 2, offset: 0 });
  assert.equal(all.total, 3);
  assert.equal(all.rows.length, 2);
  assert.deepEqual(all.rows.map((m) => m.role), ['user', 'assistant']);
  const page2 = M.readMessages(db, resolved.found.key, { limit: 2, offset: 2 });
  assert.equal(page2.rows.length, 1);
  const onlyUser = M.readMessages(db, resolved.found.key, { role: 'user', limit: 1, offset: 1 });
  assert.equal(onlyUser.total, 2);
  assert.equal(onlyUser.rows.length, 1);
  assert.equal(onlyUser.rows[0].role, 'user');

  // --- changed file is re-indexed (size changes) ---
  baseEvents.push({ type: 'user/message', seq: 7, time: 1700000004000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第三轮聊到了跨会话索引' }] } });
  writeFileSync(file, baseEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const r3 = await M.syncSessionIndex(db, { root });
  assert.equal(r3.updated, 1);
  assert.equal(r3.messages, 4);
  assert.equal(r3.totalMessages, 4);
  assert.equal(M.searchMessages(db, { query: '跨会话索引' }).length, 1);

  // --- missing root keeps the old index (must not delete rows) ---
  const rMissing = await M.syncSessionIndex(db, { root: join(dir, 'no-such-sessions') });
  assert.equal(rMissing.rootMissing, true);
  assert.equal(rMissing.removed, 0);
  assert.equal(rMissing.totalSessions, 1);
  assert.equal(rMissing.totalMessages, 4);

  // --- deleting a session file drops its rows on the next sync ---
  unlinkSync(file);
  const r4 = await M.syncSessionIndex(db, { root });
  assert.equal(r4.removed, 1);
  assert.equal(r4.totalSessions, 0);
  assert.equal(r4.totalMessages, 0);
  db.close();
  db = undefined;

  // --- tools: registration + auto sync before search + throttled read ---
  const root2 = join(dir, 'sessions2');
  const ws2 = join(root2, 'ws-b', 'session-bbb222');
  mkdirSync(ws2, { recursive: true });
  const events2 = baseEvents.map((e, i) => (i === 0 ? { ...e, id: 'session-bbb222' } : e));
  writeFileSync(join(ws2, 'session.jsonl'), events2.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const oldRoot = process.env.DSH_SESSION_INDEX_ROOT;
  const oldDb = process.env.DSH_SESSION_INDEX_DB;
  process.env.DSH_SESSION_INDEX_ROOT = root2;
  process.env.DSH_SESSION_INDEX_DB = join(dir, 'data2', 'session-index.sqlite');
  const tools = [];
  let logged = 0;
  M.registerSessionTools((t) => tools.push(t), () => { logged++; });
  assert.deepEqual(tools.map((t) => t.name), ['memory_session_search', 'memory_session_read']);
  assert.deepEqual(tools[0].parameters.required, ['query']);
  assert.deepEqual(tools[1].parameters.required, ['session_id']);

  const searchTool = tools[0];
  const searchOut = await searchTool.execute({ query: '记忆插件', limit: 5 }, {});
  assert.equal(searchOut.hits.length, 2);
  assert.equal(searchOut.hits[0].session_id, 'bbb222');
  assert.equal(searchOut.hits[0].title, '测试会话');
  assert.match(searchOut.note, /索引已自动同步到最新/);
  const rendered = searchTool.output.render({}, searchOut);
  assert.ok(rendered[0].text.includes('memory_session_read(session_id="bbb222")'));

  const readTool = tools[1];
  const readOut = await readTool.execute({ session_id: 'bbb222', limit: 2, offset: 1 }, {});
  assert.equal(readOut.found, true);
  assert.equal(readOut.total, 4);
  assert.equal(readOut.messages.length, 2);
  assert.match(readOut.note, /索引刚同步过/);
  assert.ok(readOut.messages[0].text.length > 0);
  const ambiguous = await readTool.execute({ session_id: 'zzz' }, {});
  assert.equal(ambiguous.found, false);
  assert.equal(ambiguous.candidates.length, 0);
  const throttled = await M.autoSyncSessionIndex({ minIntervalMs: 60_000 });
  assert.equal(throttled.ran, false, 'auto sync is throttled within the interval');
  assert.ok(logged >= 0);

  // --- background loop kicks off a sync by itself ---
  const root3 = join(dir, 'sessions3');
  const ws3 = join(root3, 'ws-c', 'session-ccc333');
  mkdirSync(ws3, { recursive: true });
  const events3 = baseEvents.map((e, i) => (i === 0 ? { ...e, id: 'session-ccc333' } : e));
  writeFileSync(join(ws3, 'session.jsonl'), events3.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const db3 = join(dir, 'data3', 'session-index.sqlite');
  const stop = M.startSessionIndexAutoSync({ root: root3, db: db3, intervalMs: 60_000, yieldEvery: 1 });
  let autoCount = 0;
  try {
    for (let i = 0; i < 100; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      // the loop's own sync is single-flight; after it finishes this returns the DB total
      const probe = M.openSessionIndexDb(db3);
      try {
        autoCount = Number(probe.prepare('SELECT count(*) AS n FROM sessions').get().n);
      } finally {
        probe.close();
      }
      if (autoCount > 0) break;
    }
  } finally {
    stop();
  }
  assert.ok(autoCount >= 1, 'background loop indexes new sessions without a tool call');

  if (oldRoot === undefined) delete process.env.DSH_SESSION_INDEX_ROOT;
  else process.env.DSH_SESSION_INDEX_ROOT = oldRoot;
  if (oldDb === undefined) delete process.env.DSH_SESSION_INDEX_DB;
  else process.env.DSH_SESSION_INDEX_DB = oldDb;

  console.log('session-index ok');
} finally {
  try { db?.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
}
