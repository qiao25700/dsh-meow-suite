// Session-index tests: pure module + tool execution, no DSH host required.
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { zstdCompressSync } from 'node:zlib';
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
  assert.throws(() => M.parseSession('{"type":"session"}\n{坏行\n'), /会话 JSONL 第 2 行解析失败/, 'a malformed JSONL line fails the whole file');
  assert.throws(() => M.parseSession('null\n'), /不是有效事件/, 'a non-object JSONL line fails the whole file');

  // --- first sync / incremental ---
  const dbFile = join(dir, 'data', 'session-index.sqlite');
  db = M.openSessionIndexDb(dbFile);
  const r1 = await M.syncSessionIndex(db, { root, yieldEvery: 1 });
  assert.equal(r1.files, 1);
  assert.equal(r1.indexed, 1);
  assert.equal(r1.messages, 3);
  assert.equal(r1.totalSessions, 1);
  assert.equal(r1.totalMessages, 3);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, M.SESSION_INDEX_SCHEMA_VERSION);
  const r2 = await M.syncSessionIndex(db, { root });
  assert.equal(r2.skipped, 1, 'unchanged file is skipped by size + mtime');
  assert.equal(r2.messages, 0);
  assert.equal(r2.totalMessages, 3);

  const stats = M.getSessionIndexStats(db);
  assert.equal(stats.sessions, 1);
  assert.equal(stats.messages, 3);
  assert.deepEqual(stats.byRole, { user: 2, assistant: 1 });

  // --- search: trigram FTS for >= 3 chars, bigram FTS for two chars, LIKE fallback for single chars ---
  assert.equal(M.bigramTerms('蓝鲸每天吃四吨磷虾'), '蓝鲸 鲸每 每天 天吃 吃四 四吨 吨磷 磷虾');
  assert.equal(M.bigramTerms('Hello 世界'), 'he el ll lo 世界');
  const hits = M.searchMessages(db, { query: '记忆插件' });
  assert.equal(hits.length, 2);
  assert.ok(hits.some((h) => h.role === 'user' && h.snippet.includes('【记忆插件】')));
  const assistantHits = M.searchMessages(db, { query: '记忆插件', role: 'assistant' });
  assert.equal(assistantHits.length, 1);
  assert.equal(assistantHits[0].role, 'assistant');
  const shortHits = M.searchMessages(db, { query: '蓝鲸' });
  assert.equal(shortHits.length, 1, 'two-character query is answered by the bigram index');
  assert.equal(shortHits[0].role, 'user');
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM messages_terms_fts WHERE messages_terms_fts MATCH ?').get('"蓝鲸"').n,
    1,
    'messages_terms_fts really contains the bigram tokens',
  );
  const singleHits = M.searchMessages(db, { query: '虾' });
  assert.equal(singleHits.length, 1, 'single-character query still falls back to LIKE');
  assert.ok(singleHits[0].snippet.includes('【虾】'));
  assert.equal(M.searchMessages(db, { query: '记忆插件 同步' }).length, 1, 'space-separated terms are ANDed');
  assert.equal(M.searchMessages(db, { query: '记忆插件 蓝鲸' }).length, 0, 'trigram + bigram terms intersect');
  assert.equal(M.searchMessages(db, { query: '插件 同步' }).length, 1, 'two bigram terms intersect');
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
  assert.deepEqual(all.rows.map((m) => m.ordinal), [1, 2], 'ordinal is the 1-based position in the whole session');
  const near = M.readMessages(db, resolved.found.key, { limit: 2, around: 2 });
  assert.equal(near.total, 3);
  assert.deepEqual(near.rows.map((m) => m.ordinal), [2, 3]);
  assert.equal(near.offset, 1);
  const nearUser = M.readMessages(db, resolved.found.key, { limit: 1, role: 'user', around: 3 });
  assert.equal(nearUser.total, 2);
  assert.equal(nearUser.rows.length, 1);
  assert.equal(nearUser.rows[0].role, 'user');
  assert.equal(nearUser.rows[0].ordinal, 3);
  assert.throws(() => M.readMessages(db, resolved.found.key, { around: 4 }), /超出范围/);
  assert.throws(() => M.readMessages(db, resolved.found.key, { around: 0 }), /around 必须/);
  const cut = M.readMessages(db, resolved.found.key, { limit: 2, maxChars: 10 });
  assert.equal(cut.truncated, true);
  assert.equal(cut.chars, 10);
  assert.equal(cut.rows.length, 1);
  assert.equal(cut.nextOffset, 1);
  assert.match(cut.rows[0].text, /本次输出截断/);

  // --- changed file is re-indexed (size changes) ---
  baseEvents.push({ type: 'user/message', seq: 7, time: 1700000004000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第三轮聊到了跨会话索引' }] } });
  writeFileSync(file, baseEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const r3 = await M.syncSessionIndex(db, { root });
  assert.equal(r3.updated, 1);
  assert.equal(r3.messages, 4);
  assert.equal(r3.totalMessages, 4);
  const latestHit = M.searchMessages(db, { query: '跨会话索引' });
  assert.equal(latestHit.length, 1);
  assert.equal(latestHit[0].ordinal, 4);

  // --- missing root keeps the old index (must not delete rows) ---
  const rMissing = await M.syncSessionIndex(db, { root: join(dir, 'no-such-sessions') });
  assert.equal(rMissing.rootMissing, true);
  assert.equal(rMissing.removed, 0);
  assert.equal(rMissing.totalSessions, 1);
  assert.equal(rMissing.totalMessages, 4);

  // --- 0.1.5: incomplete directory scan / empty root keeps old index (must not prune) ---
  const rPartial = await M.syncSessionIndex(db, {
    root,
    walk: () => ({ files: [], incomplete: true, rootEmpty: false }),
  });
  assert.equal(rPartial.incomplete, true);
  assert.equal(rPartial.removed, 0);
  assert.equal(rPartial.totalSessions, 1);
  assert.equal(rPartial.totalMessages, 4);
  const emptyRoot = join(dir, 'empty-sessions');
  mkdirSync(emptyRoot, { recursive: true });
  const rEmptyRoot = await M.syncSessionIndex(db, { root: emptyRoot });
  assert.equal(rEmptyRoot.incomplete, true);
  assert.equal(rEmptyRoot.files, 0);
  assert.equal(rEmptyRoot.removed, 0);
  assert.equal(rEmptyRoot.totalSessions, 1);
  assert.equal(rEmptyRoot.totalMessages, 4);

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
  // 真实目录遍历里某个子目录读不了：其余文件照常返回，但必须标 incomplete
  const scan2 = M.walkSessions(root2, (d) => {
    if (d === ws2) throw new Error('模拟子目录读不了');
    return readdirSync(d, { withFileTypes: true });
  });
  assert.ok(scan2);
  assert.equal(scan2.incomplete, true);
  assert.equal(scan2.rootEmpty, false);
  assert.equal(scan2.files.length, 0);
  const events2 = baseEvents.map((e, i) => (i === 0 ? { ...e, id: 'session-bbb222' } : e));
  writeFileSync(join(ws2, 'session.jsonl'), events2.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const oldRoot = process.env.DSH_SESSION_INDEX_ROOT;
  const oldDb = process.env.DSH_SESSION_INDEX_DB;
  process.env.DSH_SESSION_INDEX_ROOT = root2;
  process.env.DSH_SESSION_INDEX_DB = join(dir, 'data2', 'session-index.sqlite');
  const tools = [];
  let logged = 0;
  M.registerSessionTools((t) => tools.push(t), () => { logged++; });
  assert.deepEqual(tools.map((t) => t.name), ['memory_session_search', 'memory_session_read', 'memory_session_list']);
  assert.deepEqual(tools[0].parameters.required, ['query']);
  assert.deepEqual(tools[1].parameters.required, ['session_id']);
  assert.equal(tools[2].parameters.required, undefined);
  assert.ok(tools.every((tool) => tool.description.includes(M.HISTORY_REFERENCE_NOTICE)), 'all three tool descriptions carry the history boundary notice');

  const searchTool = tools[0];
  const searchOut = await searchTool.execute({ query: '记忆插件', limit: 5 }, {});
  assert.equal(searchOut.hits.length, 2);
  assert.equal(searchOut.total, 2);
  assert.equal(searchOut.next_offset, null);
  assert.equal(searchOut.per_session, 2);
  assert.equal(searchOut.hits[0].session_id, 'bbb222');
  assert.equal(searchOut.hits[0].title, '测试会话');
  assert.match(searchOut.note, /索引已自动同步到最新/);
  assert.ok(searchOut.note.includes(M.HISTORY_REFERENCE_NOTICE), 'search output carries the history boundary notice');
  const rendered = searchTool.output.render({}, searchOut);
  assert.match(rendered[0].text, /memory_session_read\(session_id="bbb222", around=\d+\)/);
  assert.ok(rendered[0].text.includes(M.HISTORY_REFERENCE_NOTICE), 'rendered search output keeps the boundary notice');
  const pagedSearch = await searchTool.execute({ query: '记忆插件', limit: 1 }, {});
  assert.equal(pagedSearch.hits.length, 1);
  assert.equal(pagedSearch.total, 2);
  assert.equal(pagedSearch.next_offset, 1);
  const cappedSearch = await searchTool.execute({ query: '记忆插件', limit: 5, per_session: 1 }, {});
  assert.equal(cappedSearch.hits.length, 1);
  assert.equal(cappedSearch.total, 2);
  assert.equal(cappedSearch.next_offset, null);
  const filteredSearch = await searchTool.execute({ query: '记忆插件', after: '2023-11-15', dir: 'demo' }, {});
  assert.equal(filteredSearch.hits.length, 2);
  const noneSearch = await searchTool.execute({ query: '记忆插件', dir: 'no-such-dir' }, {});
  assert.equal(noneSearch.hits.length, 0);
  assert.equal(noneSearch.total, 0);

  const readTool = tools[1];
  const readOut = await readTool.execute({ session_id: 'bbb222', limit: 2, offset: 1 }, {});
  assert.equal(readOut.found, true);
  assert.equal(readOut.total, 4);
  assert.equal(readOut.messages.length, 2);
  assert.deepEqual(readOut.messages.map((m) => m.message_no), [2, 3]);
  assert.equal(readOut.offset, 1);
  assert.equal(readOut.next_offset, 3);
  assert.equal(readOut.truncated, false);
  assert.match(readOut.note, /索引刚同步过/);
  assert.ok(readOut.note.includes(M.HISTORY_REFERENCE_NOTICE), 'read output carries the history boundary notice');
  assert.ok(readOut.messages[0].text.length > 0);
  const aroundOut = await readTool.execute({ session_id: 'bbb222', around: 3, limit: 3 }, {});
  assert.equal(aroundOut.found, true);
  assert.deepEqual(aroundOut.messages.map((m) => m.message_no), [2, 3, 4]);
  assert.equal(aroundOut.offset, 1);
  assert.match(aroundOut.note, /以整会话第 3 条为中心/);
  await assert.rejects(() => readTool.execute({ session_id: 'bbb222', around: 99 }, {}), /超出范围/);
  const ambiguous = await readTool.execute({ session_id: 'zzz' }, {});
  assert.equal(ambiguous.found, false);
  assert.equal(ambiguous.candidates.length, 0);
  assert.ok(ambiguous.note.includes(M.HISTORY_REFERENCE_NOTICE), 'not-found read output also carries the boundary notice');
  const listTool = tools[2];
  const listOut = await listTool.execute({ limit: 5 }, {});
  assert.equal(listOut.total, 1);
  assert.equal(listOut.sessions.length, 1);
  assert.equal(listOut.next_offset, null);
  assert.equal(listOut.sessions[0].session_id, 'bbb222');
  assert.equal(listOut.sessions[0].title, '测试会话');
  assert.equal(listOut.sessions[0].message_count, 4);
  assert.equal(listOut.sessions[0].opening, '记忆插件能不能自动运行');
  assert.equal(listOut.sessions[0].latest, '第三轮聊到了跨会话索引');
  assert.equal(listOut.sessions[0].latest_role, 'user');
  assert.match(listOut.note, /索引/);
  assert.ok(listOut.note.includes(M.HISTORY_REFERENCE_NOTICE), 'list output carries the history boundary notice');
  const listRendered = listTool.output.render({}, listOut);
  assert.match(listRendered[0].text, /memory_session_read\(session_id="bbb222"\)/);
  assert.ok(listRendered[0].text.includes(M.HISTORY_REFERENCE_NOTICE), 'rendered list output keeps the boundary notice');
  const listEmptyPage = await listTool.execute({ limit: 1, offset: 1 }, {});
  assert.equal(listEmptyPage.total, 1);
  assert.equal(listEmptyPage.sessions.length, 0);
  assert.match(listEmptyPage.note, /offset=1 之后没有更多/);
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

  // --- 0.1.3：时间/目录/per_session 过滤、翻页、around 与旧库迁移 ---
  const root4 = join(dir, 'sessions4');
  const t = (s) => Date.parse(s);
  const addSession = (rel, id, cwd, lines) => {
    const folder = join(root4, rel, `session-${id}`);
    mkdirSync(folder, { recursive: true });
    const events = [
      { type: 'session', id: `session-${id}`, cwd, createdAt: lines[0].time },
      { type: 'session/title', data: { title: `第四组-${id}` } },
    ];
    lines.forEach((line, i) => {
      const seq = i + 1;
      if (line.role === 'user') {
        events.push({ type: 'user/message', seq, time: line.time, data: { source: { kind: 'user' }, content: [{ type: 'text', text: line.text }] } });
      } else {
        events.push({ type: 'assistant/message', seq, time: line.time, data: { message: { content: [{ type: 'text', text: line.text }] } } });
      }
    });
    writeFileSync(join(folder, 'session.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  };
  addSession('ws-red', 'ddd444', 'D:\\项目\\Alpha', [
    { role: 'user', time: t('2026-01-01T12:00:00+08:00'), text: '苹果 香蕉 第一条 蓝莓派' },
    { role: 'assistant', time: t('2026-01-02T12:00:00+08:00'), text: '苹果 樱桃 第二条' },
    { role: 'user', time: t('2026-01-03T12:00:00+08:00'), text: '苹果 橙子 第三条' },
    { role: 'assistant', time: t('2026-01-04T12:00:00+08:00'), text: '苹果 葡萄 第四条' },
    { role: 'user', time: t('2026-01-05T12:00:00+08:00'), text: '苹果 柚子 第五条' },
  ]);
  addSession('ws-blue', 'eee555', 'D:\\项目\\Beta', [
    { role: 'user', time: t('2026-01-01T20:00:00+08:00'), text: '苹果 便签' },
    { role: 'assistant', time: t('2026-01-02T20:00:00+08:00'), text: '苹果 备注' },
  ]);
  const db4 = M.openSessionIndexDb(join(dir, 'data4', 'session-index.sqlite'));
  try {
    const sync4 = await M.syncSessionIndex(db4, { root: root4, yieldEvery: 1 });
    assert.equal(sync4.totalSessions, 2);
    assert.equal(sync4.totalMessages, 7);

    const pageAll = M.searchMessagesPage(db4, { query: '苹果', limit: 10 });
    assert.equal(pageAll.total, 7);
    assert.equal(pageAll.rows.length, 4, 'default per-session cap keeps at most two messages from each session');
    const perKey = new Map();
    for (const row of pageAll.rows) perKey.set(row.key, (perKey.get(row.key) ?? 0) + 1);
    assert.deepEqual([...perKey.values()].sort(), [2, 2]);
    assert.equal(pageAll.nextOffset, null);

    const page1 = M.searchMessagesPage(db4, { query: '苹果', limit: 2 });
    assert.equal(page1.rows.length, 2);
    assert.equal(page1.offset, 0);
    assert.equal(page1.nextOffset, 2);
    const page2 = M.searchMessagesPage(db4, { query: '苹果', limit: 2, offset: 2 });
    assert.equal(page2.rows.length, 2);
    assert.equal(page2.nextOffset, null);
    const pageFar = M.searchMessagesPage(db4, { query: '苹果', limit: 2, offset: 99 });
    assert.equal(pageFar.rows.length, 0);
    assert.equal(pageFar.total, 7);
    assert.equal(pageFar.nextOffset, null);

    const capOne = M.searchMessagesPage(db4, { query: '苹果', limit: 10, perSession: 1 });
    assert.equal(capOne.rows.length, 2);
    assert.equal(new Set(capOne.rows.map((r) => r.key)).size, 2);
    assert.equal(capOne.total, 7);

    const day2 = M.searchMessagesPage(db4, { query: '苹果', limit: 10, after: '2026-01-02', before: '2026-01-02' });
    assert.equal(day2.total, 2, 'YYYY-MM-DD is interpreted in Beijing time, both ends inclusive');
    assert.ok(day2.rows.every((r) => r.time >= t('2026-01-02T00:00:00+08:00') && r.time <= t('2026-01-02T23:59:59.999+08:00')));
    const day3to4 = M.searchMessagesPage(db4, { query: '苹果', limit: 10, after: '2026-01-03', before: '2026-01-04' });
    assert.equal(day3to4.total, 2);
    assert.throws(() => M.searchMessagesPage(db4, { query: '苹果', after: '2026-01-05', before: '2026-01-01' }), /after 不能晚于 before/);
    assert.throws(() => M.searchMessagesPage(db4, { query: '苹果', after: '明天' }), /日期格式不对/);

    const alpha = M.searchMessagesPage(db4, { query: '苹果', limit: 10, dir: 'alpha' });
    assert.equal(alpha.total, 5);
    assert.ok(alpha.rows.every((r) => r.session_id.includes('ddd444')));
    const beta = M.searchMessagesPage(db4, { query: '苹果', limit: 10, dir: 'Beta' });
    assert.equal(beta.total, 2);
    assert.equal(M.searchMessagesPage(db4, { query: '苹果', dir: '不存在' }).total, 0);

    // --- 0.1.4：会话列表（按最后活动时间倒序、摘要、过滤、翻页） ---
    const listed = M.listSessionsPage(db4);
    assert.equal(listed.total, 2);
    assert.equal(listed.offset, 0);
    assert.equal(listed.nextOffset, null);
    assert.deepEqual(listed.rows.map((r) => r.session_id), ['session-ddd444', 'session-eee555']);
    assert.equal(listed.rows[0].title, '第四组-ddd444');
    assert.equal(listed.rows[0].cwd, 'D:\\项目\\Alpha');
    assert.equal(listed.rows[0].message_count, 5);
    assert.equal(listed.rows[0].time, t('2026-01-05T12:00:00+08:00'));
    assert.equal(listed.rows[0].opening, '苹果 香蕉 第一条 蓝莓派');
    assert.equal(listed.rows[0].latest, '苹果 柚子 第五条');
    assert.equal(listed.rows[0].latest_role, 'user');
    assert.equal(listed.rows[1].message_count, 2);
    assert.equal(listed.rows[1].time, t('2026-01-02T20:00:00+08:00'));
    assert.equal(listed.rows[1].opening, '苹果 便签');
    assert.equal(listed.rows[1].latest, '苹果 备注');
    assert.equal(listed.rows[1].latest_role, 'assistant');

    const listPage1 = M.listSessionsPage(db4, { limit: 1 });
    assert.equal(listPage1.rows.length, 1);
    assert.equal(listPage1.nextOffset, 1);
    const listPage2 = M.listSessionsPage(db4, { limit: 1, offset: 1 });
    assert.equal(listPage2.rows.length, 1);
    assert.equal(listPage2.rows[0].session_id, 'session-eee555');
    assert.equal(listPage2.nextOffset, null);
    const listFar = M.listSessionsPage(db4, { limit: 1, offset: 99 });
    assert.equal(listFar.total, 2);
    assert.equal(listFar.rows.length, 0);
    assert.equal(listFar.nextOffset, null);

    assert.equal(M.listSessionsPage(db4, { dir: 'alpha' }).total, 1);
    assert.equal(M.listSessionsPage(db4, { dir: 'Alpha' }).rows[0].session_id, 'session-ddd444');
    assert.equal(M.listSessionsPage(db4, { dir: 'Beta' }).rows[0].session_id, 'session-eee555');
    assert.equal(M.listSessionsPage(db4, { dir: '不存在' }).total, 0);
    assert.equal(M.listSessionsPage(db4, { after: '2026-01-03' }).total, 1);
    assert.equal(M.listSessionsPage(db4, { after: '2026-01-03' }).rows[0].session_id, 'session-ddd444');
    assert.equal(M.listSessionsPage(db4, { before: '2026-01-03' }).total, 1);
    assert.equal(M.listSessionsPage(db4, { before: '2026-01-03' }).rows[0].session_id, 'session-eee555');
    assert.equal(M.listSessionsPage(db4, { after: '2026-01-02', before: '2026-01-02' }).total, 1, 'date bounds use Beijing whole days on session activity');
    assert.throws(() => M.listSessionsPage(db4, { after: '2026-01-05', before: '2026-01-01' }), /after 不能晚于 before/);
    assert.throws(() => M.listSessionsPage(db4, { after: '明天' }), /日期格式不对/);

    const mixed = M.searchMessagesPage(db4, { query: '苹果 第五条', limit: 10 });
    assert.equal(mixed.total, 1);
    assert.equal(mixed.rows[0].ordinal, 5);
    const single = M.searchMessagesPage(db4, { query: '莓', limit: 10 });
    assert.equal(single.total, 1);
    assert.equal(single.rows[0].ordinal, 1);
    const fifth = M.searchMessages(db4, { query: '第五条' });
    assert.equal(fifth[0].ordinal, 5);

    const ddd = M.resolveSession(db4, 'ddd444').found;
    assert.ok(ddd);
    const windowed = M.readMessages(db4, ddd.key, { limit: 3, around: 3 });
    assert.equal(windowed.total, 5);
    assert.equal(windowed.offset, 1);
    assert.deepEqual(windowed.rows.map((m) => m.ordinal), [2, 3, 4]);
    assert.equal(windowed.rows[1].role, 'user');
    assert.equal(windowed.nextOffset, 4);
    const windowedUser = M.readMessages(db4, ddd.key, { limit: 1, role: 'user', around: 3 });
    assert.equal(windowedUser.total, 3);
    assert.equal(windowedUser.rows[0].ordinal, 3);
    assert.equal(windowedUser.rows[0].role, 'user');
    assert.throws(() => M.readMessages(db4, ddd.key, { around: 6 }), /超出范围/);
    const cut4 = M.readMessages(db4, ddd.key, { limit: 2, maxChars: 5 });
    assert.equal(cut4.truncated, true);
    assert.equal(cut4.chars, 5);
    assert.equal(cut4.rows.length, 1);
    assert.ok(cut4.rows[0].text.startsWith('苹果 香蕉'));
    assert.match(cut4.rows[0].text, /本次输出截断/);
  } finally {
    try { db4.close(); } catch { /* ignore */ }
  }

  // 模拟 0.1.2 的旧库（没有 terms 列与 bigram 索引）：打开后应自动迁移并补齐索引
  const legacyFile = join(dir, 'data-legend', 'legacy.sqlite');
  const legacyDb = M.openSessionIndexDb(legacyFile);
  try {
    await M.syncSessionIndex(legacyDb, { root: root2, yieldEvery: 1 });
    legacyDb.exec('DROP TRIGGER messages_terms_ai; DROP TRIGGER messages_terms_ad; DROP TRIGGER messages_terms_au;');
    legacyDb.exec('DROP TABLE messages_terms_fts;');
    legacyDb.exec('ALTER TABLE messages DROP COLUMN terms;');
    legacyDb.exec('PRAGMA user_version = 0;');
  } finally {
    legacyDb.close();
  }
  let migrated = M.openSessionIndexDb(legacyFile);
  try {
    const cols = migrated.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
    assert.ok(cols.includes('terms'));
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 1, 'migration records its schema version');
    assert.equal(M.searchMessages(migrated, { query: '蓝鲸' }).length, 1, 'migrated old rows are searchable by two-char terms');
    assert.equal(M.searchMessages(migrated, { query: '插件' }).length, 2, 'trigram FTS survives migration');
    assert.match(migrated.prepare("SELECT terms FROM messages WHERE text LIKE '%蓝鲸%'").get().terms, /蓝鲸/);
  } finally {
    migrated.close();
  }

  // 模拟旧迁移 ALTER 已提交、但回填前中断：terms 列在且全为 NULL、user_version 仍是 0
  let raw = new DatabaseSync(legacyFile);
  try {
    raw.exec('DROP TRIGGER messages_terms_ai; DROP TRIGGER messages_terms_ad; DROP TRIGGER messages_terms_au;');
    raw.exec('DROP TABLE messages_terms_fts;');
    raw.exec('ALTER TABLE messages DROP COLUMN terms;');
    raw.exec('PRAGMA user_version = 0;');
    raw.exec('ALTER TABLE messages ADD COLUMN terms TEXT;');
  } finally {
    raw.close();
  }
  migrated = M.openSessionIndexDb(legacyFile);
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(Number(migrated.prepare('SELECT count(*) AS n FROM messages WHERE terms IS NULL').get().n), 0, 'NULL terms are backfilled on reopen');
    assert.equal(M.searchMessages(migrated, { query: '蓝鲸' }).length, 1, 'two-char search works after resuming a half-done migration');
    assert.equal(M.searchMessages(migrated, { query: '插件' }).length, 2);
  } finally {
    migrated.close();
  }

  // 模拟回填已做完、但 terms FTS 表没建/没重建或版本号没写：user_version=0 时必须重做
  raw = new DatabaseSync(legacyFile);
  try {
    raw.exec('DROP TRIGGER messages_terms_ai; DROP TRIGGER messages_terms_ad; DROP TRIGGER messages_terms_au;');
    raw.exec('DROP TABLE messages_terms_fts;');
    raw.exec('PRAGMA user_version = 0;');
  } finally {
    raw.close();
  }
  migrated = M.openSessionIndexDb(legacyFile);
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(M.searchMessages(migrated, { query: '蓝鲸' }).length, 1, 'missing terms FTS is rebuilt when user_version says migration is unfinished');
    assert.equal(M.searchMessages(migrated, { query: '插件' }).length, 2);
  } finally {
    migrated.close();
  }

  // --- 0.1.5: corrupt zstd / corrupt JSONL keeps the old index, then retries after repair ---
  const root5 = join(dir, 'sessions5');
  const ws5 = join(root5, 'ws-e', 'session-fff666');
  mkdirSync(ws5, { recursive: true });
  const zstdFile = join(ws5, 'session.v4.jsonl.zstd');
  const events5a = [
    { type: 'session', id: 'session-fff666', cwd: 'D:\\demo5', createdAt: t('2026-02-01T00:00:00+08:00') },
    { type: 'session/title', data: { title: 'zstd 测试' } },
    { type: 'user/message', seq: 1, time: t('2026-02-01T00:01:00+08:00'), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '可靠落盘 第一条' }] } },
  ];
  const plain5a = events5a.map((e) => JSON.stringify(e)).join('\n') + '\n';
  const compressed5a = zstdCompressSync(Buffer.from(plain5a, 'utf8'));
  writeFileSync(zstdFile, compressed5a);
  const db5 = M.openSessionIndexDb(join(dir, 'data5', 'session-index.sqlite'));
  try {
    const okZstd = await M.syncSessionIndex(db5, { root: root5, yieldEvery: 1 });
    assert.equal(okZstd.failed, 0);
    assert.equal(okZstd.indexed, 1);
    assert.equal(M.searchMessages(db5, { query: '可靠落盘' }).length, 1);

    // 半截 zstd（模拟正在写入）：整个文件失败，旧索引不能丢
    writeFileSync(zstdFile, compressed5a.subarray(0, compressed5a.length - 5));
    const brokenZstd = await M.syncSessionIndex(db5, { root: root5 });
    assert.equal(brokenZstd.failed, 1);
    assert.equal(brokenZstd.removed, 0);
    assert.equal(brokenZstd.totalSessions, 1);
    assert.equal(M.searchMessages(db5, { query: '可靠落盘' }).length, 1, 'old index survives a truncated zstd file');

    // 修好后换成新关键词：必须重新解析并更新，不能被失败时保留的旧水位跳过
    const repairedText = '修复后的会话包含 紫菜包饭 关键词';
    const repairedEvents = [
      { type: 'session', id: 'session-fff666', cwd: 'D:\\demo5', createdAt: t('2026-02-01T00:00:00+08:00') },
      { type: 'session/title', data: { title: 'zstd 修复' } },
      { type: 'user/message', seq: 1, time: t('2026-02-01T00:02:00+08:00'), data: { source: { kind: 'user' }, content: [{ type: 'text', text: repairedText }] } },
    ];
    writeFileSync(zstdFile, zstdCompressSync(Buffer.from(repairedEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')));
    const fixedZstd = await M.syncSessionIndex(db5, { root: root5 });
    assert.equal(fixedZstd.failed, 0);
    assert.equal(fixedZstd.updated, 1);
    assert.equal(M.searchMessages(db5, { query: '紫菜包饭' }).length, 1);
    assert.equal(M.searchMessages(db5, { query: '可靠落盘' }).length, 0, 'old rows were replaced after a successful re-index');
  } finally {
    db5.close();
  }

  const root6 = join(dir, 'sessions6');
  const ws6 = join(root6, 'ws-f', 'session-ggg777');
  mkdirSync(ws6, { recursive: true });
  const plainFile = join(ws6, 'session.jsonl');
  const events6a = [
    { type: 'session', id: 'session-ggg777', cwd: 'D:\\demo6', createdAt: t('2026-02-02T00:00:00+08:00') },
    { type: 'user/message', seq: 1, time: t('2026-02-02T00:01:00+08:00'), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '旧内容 酸菜鱼' }] } },
  ];
  const text6a = events6a.map((e) => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(plainFile, text6a);
  const db6 = M.openSessionIndexDb(join(dir, 'data6', 'session-index.sqlite'));
  try {
    const okJson = await M.syncSessionIndex(db6, { root: root6 });
    assert.equal(okJson.indexed, 1);
    assert.equal(M.searchMessages(db6, { query: '酸菜鱼' }).length, 1);

    writeFileSync(plainFile, text6a + '{"type":"user/message", 坏行\n');
    const logs6 = [];
    const brokenJson = await M.syncSessionIndex(db6, { root: root6, log: (m) => logs6.push(m) });
    assert.equal(brokenJson.failed, 1);
    assert.equal(brokenJson.removed, 0);
    assert.equal(brokenJson.totalSessions, 1);
    assert.equal(M.searchMessages(db6, { query: '酸菜鱼' }).length, 1, 'old index survives a malformed JSONL line');
    assert.ok(logs6.some((m) => /会话 JSONL 第 3 行解析失败/.test(m)), 'failure log names the malformed line');

    const events6b = [
      { type: 'session', id: 'session-ggg777', cwd: 'D:\\demo6', createdAt: t('2026-02-02T00:01:00+08:00') },
      { type: 'user/message', seq: 1, time: t('2026-02-02T00:02:00+08:00'), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '新内容 麻婆豆腐' }] } },
    ];
    writeFileSync(plainFile, events6b.map((e) => JSON.stringify(e)).join('\n') + '\n');
    const fixedJson = await M.syncSessionIndex(db6, { root: root6 });
    assert.equal(fixedJson.failed, 0);
    assert.equal(fixedJson.updated, 1);
    assert.equal(M.searchMessages(db6, { query: '麻婆豆腐' }).length, 1);
    assert.equal(M.searchMessages(db6, { query: '酸菜鱼' }).length, 0);
  } finally {
    db6.close();
  }

  console.log('session-index ok');
} finally {
  try { db?.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
}
