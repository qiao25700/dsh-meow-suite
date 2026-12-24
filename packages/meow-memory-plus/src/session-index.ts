/**
 * 跨会话原文索引（2026-12-24 主人拍板并进 meow-memory 插件，不另装插件）。
 *
 * 设计借鉴 dsh-reference-session-collector 的「只读投影 + FTS5 + 增量水位」：
 * - 只读扫描 $DSH_HOME/sessions 下的历史会话压缩包，抽 user/message（source.kind=user）
 *   与 assistant/message 的正文段；不索引 reasoning、工具结果、插件注入、time-context；
 * - 副本放 $DSH_HOME/data/session-index.sqlite（与 bin/session-index.mjs 共用同一库与表结构）；
 * - 插件启动后自动做增量同步（按文件大小 + mtime 跳过未变文件），之后每 5 分钟巡检一次；
 *   两个工具执行前也会顺手增量同步（5 秒节流），所以刚发生的新会话不必手动 sync；
 * - 源会话文件只读，索引库随时可从源文件重建；库内含聊天原文，只留本机。
 *
 * shortcut: 单条消息只存前 20000 字（超长粘贴只能搜到前半段）；要全文匹配时改存分片。
 * shortcut: 索引只认 v4 会话格式（user/message、assistant/message、session、session/title）。
 */

import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdDecompressSync } from 'node:zlib'

export const MAX_TEXT = 20000
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const SESSION_FILE_RE = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/
/** meow-memory 的注入/整理模板，不是真实对话。 */
const NOISE_RE = /^\s*\[meow-(?:dream|reflect|memory)/
const DEFAULT_AUTO_SYNC_INTERVAL_MS = 5 * 60_000
const TOOL_AUTO_SYNC_MIN_INTERVAL_MS = 5_000

export interface SessionIndexPaths {
  root: string
  db: string
}

/** 默认位置：DSH_HOME/sessions 与 DSH_HOME/data/session-index.sqlite（可用环境变量覆盖）。 */
export function sessionIndexPaths(overrides: { root?: string; db?: string } = {}): SessionIndexPaths {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return {
    root: overrides.root || process.env.DSH_SESSION_INDEX_ROOT || join(dshHome, 'sessions'),
    db: overrides.db || process.env.DSH_SESSION_INDEX_DB || join(dshHome, 'data', 'session-index.sqlite'),
  }
}

/** 解压会话文件。新版 Node 的 zstdDecompressSync 能吃多帧；失败时退回按魔数逐帧解。 */
export function decodeSessionFile(file: string): string {
  const buf = readFileSync(file)
  if (!file.endsWith('.zstd')) return buf.toString('utf8')
  try {
    return zstdDecompressSync(buf).toString('utf8')
  } catch (firstErr) {
    const parts: string[] = []
    let cursor = 0
    while (cursor < buf.length) {
      const start = buf.indexOf(ZSTD_MAGIC, cursor)
      if (start === -1) break
      const next = buf.indexOf(ZSTD_MAGIC, start + ZSTD_MAGIC.length)
      const end = next === -1 ? buf.length : next
      try {
        parts.push(zstdDecompressSync(buf.subarray(start, end)).toString('utf8'))
      } catch { /* 单帧损坏就跳过 */ }
      cursor = end
    }
    if (parts.length === 0) throw firstErr
    return parts.join('')
  }
}

export interface SessionMessage {
  seq: number | null
  role: 'user' | 'assistant'
  time: number | null
  text: string
}

export interface SessionMeta {
  id: string | null
  title: string | null
  cwd: string | null
  createdAt: number | null
}

function textBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ''
  const body = blocks
    .filter((b): b is { type: string; text: string } => (
      b !== null && typeof b === 'object' && (b as { type?: unknown }).type === 'text'
      && typeof (b as { text?: unknown }).text === 'string'
    ))
    .map((b) => b.text)
    .join('\n')
    .trim()
  if (!body || NOISE_RE.test(body)) return ''
  return body
}

function clip(text: string): string {
  // shortcut: 单条消息只存前 20000 字；若以后要全文匹配超长粘贴内容，改存分片或去掉上限
  if (text.length <= MAX_TEXT) return text
  return text.slice(0, MAX_TEXT) + `\n…[索引截断：原消息 ${text.length} 字，完整原文见会话文件]`
}

/** 从 JSONL 文本里提取会话元信息与正文消息（剔除 reasoning / 系统注入块）。 */
export function parseSession(text: string): { meta: SessionMeta; messages: SessionMessage[] } {
  const meta: SessionMeta = { id: null, title: null, cwd: null, createdAt: null }
  const messages: SessionMessage[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'session') {
      if (typeof ev.id === 'string') meta.id = ev.id
      if (typeof ev.cwd === 'string') meta.cwd = ev.cwd
      if (Number.isFinite(ev.createdAt)) meta.createdAt = ev.createdAt as number
    } else if (ev.type === 'session/title') {
      const data = ev.data as { title?: unknown } | undefined
      const t = data && data.title
      if (typeof t === 'string' && t.trim()) meta.title = t.trim()
    } else if (ev.type === 'user/message') {
      const data = ev.data as { source?: { kind?: unknown }; content?: unknown } | undefined
      const srcKind = data && data.source && data.source.kind
      // 只收真人输入；plugin:* / time-context / skill-catalog / runtime-context 等都是系统注入
      if (srcKind && srcKind !== 'user') continue
      const body = textBlocks(data && data.content)
      if (body) {
        messages.push({
          seq: typeof ev.seq === 'number' ? ev.seq : null,
          role: 'user',
          time: typeof ev.time === 'number' ? ev.time : null,
          text: clip(body),
        })
      }
    } else if (ev.type === 'assistant/message') {
      const data = ev.data as { message?: { source?: { kind?: unknown }; content?: unknown } } | undefined
      const msg = data && data.message
      const srcKind = msg && msg.source && msg.source.kind
      if (srcKind === 'fish-memory') continue
      const body = textBlocks(msg && msg.content)
      if (body) {
        messages.push({
          seq: typeof ev.seq === 'number' ? ev.seq : null,
          role: 'assistant',
          time: typeof ev.time === 'number' ? ev.time : null,
          text: clip(body),
        })
      }
    }
  }
  return { meta, messages }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  key TEXT PRIMARY KEY,
  session_id TEXT,
  title TEXT,
  cwd TEXT,
  created_at INTEGER,
  last_time INTEGER,
  file_path TEXT,
  size INTEGER,
  mtime_ms INTEGER,
  message_count INTEGER,
  indexed_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  seq INTEGER,
  role TEXT NOT NULL,
  time INTEGER,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_key ON messages(key);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  text,
  content='messages',
  content_rowid='id',
  tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
END;
`

export function openSessionIndexDb(dbFile: string): DatabaseSync {
  if (dbFile !== ':memory:') mkdirSync(dirname(dbFile), { recursive: true })
  const db = new DatabaseSync(dbFile)
  try {
    db.exec('PRAGMA busy_timeout = 5000;')
    if (dbFile !== ':memory:') db.exec('PRAGMA journal_mode = WAL;')
    db.exec(SCHEMA)
  } catch (error) {
    try { db.close() } catch { /* 关库失败不阻塞 */ }
    throw error
  }
  return db
}

/** 返回 null 表示根目录存在但读不了（调用方应保留旧索引，不能当成「会话全没了」）。 */
function walkSessions(dir: string): string[] | null {
  const out: string[] = []
  const stack = [dir]
  let first = true
  while (stack.length) {
    const cur = stack.pop() as string
    let entries
    try {
      entries = readdirSync(cur, { withFileTypes: true })
    } catch {
      if (first) return null
      continue
    }
    first = false
    for (const ent of entries) {
      const full = join(cur, ent.name)
      if (ent.isDirectory()) stack.push(full)
      else if (ent.isFile() && SESSION_FILE_RE.test(ent.name)) out.push(full)
    }
  }
  out.sort()
  return out
}

export interface IndexFileResult {
  status: 'skipped' | 'indexed' | 'updated'
  messages: number
}

export function indexSessionFile(
  db: DatabaseSync,
  { file, key, force = false }: { file: string; key: string; force?: boolean },
): IndexFileResult {
  const st = statSync(file)
  const mtime = Math.round(st.mtimeMs)
  const existing = db.prepare('SELECT size, mtime_ms FROM sessions WHERE key = ?').get(key) as
    | { size: number; mtime_ms: number }
    | undefined
  if (!force && existing && Number(existing.size) === st.size && Number(existing.mtime_ms) === mtime) {
    return { status: 'skipped', messages: 0 }
  }
  const { meta, messages } = parseSession(decodeSessionFile(file))
  const now = Date.now()
  const lastTime = messages.reduce<number>((max, m) => (
    m.time !== null && Number.isFinite(m.time) && m.time > max ? m.time : max
  ), 0) || null
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM messages WHERE key = ?').run(key)
    db.prepare(`INSERT INTO sessions
      (key, session_id, title, cwd, created_at, last_time, file_path, size, mtime_ms, message_count, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        session_id=excluded.session_id, title=excluded.title, cwd=excluded.cwd,
        created_at=excluded.created_at, last_time=excluded.last_time, file_path=excluded.file_path,
        size=excluded.size, mtime_ms=excluded.mtime_ms, message_count=excluded.message_count,
        indexed_at=excluded.indexed_at`)
      .run(key, meta.id, meta.title, meta.cwd, meta.createdAt, lastTime, file, st.size, mtime, messages.length, now)
    const ins = db.prepare('INSERT INTO messages (key, seq, role, time, text) VALUES (?, ?, ?, ?, ?)')
    for (const m of messages) ins.run(key, m.seq, m.role, m.time, m.text)
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* 忽略 */ }
    throw error
  }
  return { status: existing ? 'updated' : 'indexed', messages: messages.length }
}

export interface SessionIndexSyncResult {
  files: number
  indexed: number
  updated: number
  skipped: number
  failed: number
  removed: number
  messages: number
  totalSessions: number
  totalMessages: number
  rootMissing?: boolean
}

function indexTotals(db: DatabaseSync): { totalSessions: number; totalMessages: number } {
  const totals = db.prepare('SELECT count(*) AS n, coalesce(sum(message_count),0) AS m FROM sessions').get() as
    { n: number; m: number }
  return { totalSessions: Number(totals.n), totalMessages: Number(totals.m) }
}

/**
 * 增量同步。每处理 yieldEvery 个文件让出一次事件循环，避免首次建索引（数百个会话要数秒）
 * 把宿主卡住。返回结果里的 rootMissing=true 表示根目录不存在/不可读、旧索引原样保留。
 */
export async function syncSessionIndex(
  db: DatabaseSync,
  { root, force = false, log = () => {}, yieldEvery = 25 }: {
    root: string
    force?: boolean
    log?: (message: string) => void
    yieldEvery?: number
  },
): Promise<SessionIndexSyncResult> {
  if (!root) throw new Error('syncSessionIndex 需要 root 路径')
  const files = existsSync(root) ? walkSessions(root) : null
  if (files === null) {
    const totals = indexTotals(db)
    log(`会话根目录不存在或读不了，保留现有索引：${root}`)
    return { files: 0, indexed: 0, updated: 0, skipped: 0, failed: 0, removed: 0, messages: 0, ...totals, rootMissing: true }
  }
  const result: SessionIndexSyncResult = {
    files: files.length, indexed: 0, updated: 0, skipped: 0, failed: 0, removed: 0, messages: 0,
    totalSessions: 0, totalMessages: 0,
  }
  const seen = new Set<string>()
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    const key = relative(root, file).split(sep).join('/')
    seen.add(key)
    try {
      const r = indexSessionFile(db, { file, key, force })
      result[r.status]++
      result.messages += r.messages
    } catch (error) {
      result.failed++
      log(`[跳过] ${key}：${error instanceof Error ? error.message : String(error)}`)
    }
    if (yieldEvery > 0 && (i + 1) % yieldEvery === 0 && i + 1 < files.length) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }
  const existingKeys = (db.prepare('SELECT key FROM sessions').all() as Array<{ key: string }>).map((r) => r.key)
  db.exec('BEGIN IMMEDIATE')
  try {
    const delMsgs = db.prepare('DELETE FROM messages WHERE key = ?')
    const delSession = db.prepare('DELETE FROM sessions WHERE key = ?')
    for (const key of existingKeys) {
      if (seen.has(key)) continue
      delMsgs.run(key)
      delSession.run(key)
      result.removed++
    }
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* 忽略 */ }
    throw error
  }
  Object.assign(result, indexTotals(db))
  return result
}

/** 命中位置附近的一段摘要，命中词用【】包起来。 */
export function makeSnippet(text: string, terms: string[], radius = 70): string {
  const flat = String(text).replace(/\s+/g, ' ').trim()
  const lower = flat.toLowerCase()
  let best = -1
  let bestLen = 0
  for (const t of terms) {
    if (!t) continue
    const i = lower.indexOf(t.toLowerCase())
    if (i >= 0 && (best === -1 || i < best)) {
      best = i
      bestLen = t.length
    }
  }
  if (best === -1) return flat.slice(0, radius * 2) + (flat.length > radius * 2 ? '…' : '')
  const start = Math.max(0, best - radius)
  const end = Math.min(flat.length, best + bestLen + radius)
  return (start > 0 ? '…' : '') + flat.slice(start, best) + '【' + flat.slice(best, best + bestLen) + '】'
    + flat.slice(best + bestLen, end) + (end < flat.length ? '…' : '')
}

function charLen(s: string): number {
  return [...s].length
}

export interface SessionSearchRow {
  id: number
  key: string
  role: 'user' | 'assistant'
  time: number | null
  text: string
  title: string | null
  session_id: string | null
  snippet: string
}

export function searchMessages(
  db: DatabaseSync,
  { query, role = 'all', limit = 8 }: { query: string; role?: string; limit?: number },
): SessionSearchRow[] {
  if (!['all', 'user', 'assistant'].includes(role)) throw new Error('role 只能是 all / user / assistant')
  const n = Math.max(1, Math.min(50, Number(limit) || 8))
  const terms = String(query || '').trim().split(/\s+/).filter(Boolean)
  if (terms.length === 0) throw new Error('查询词不能为空')
  const useFts = terms.every((t) => charLen(t) >= 3) // trigram 分词器至少 3 个字才走 FTS
  let rows: SessionSearchRow[]
  if (useFts) {
    const match = terms.map((t) => '"' + t.replace(/"/g, '""') + '"').join(' ')
    const sql = `SELECT m.id, m.key, m.role, m.time, m.text, s.title, s.session_id
      FROM messages_fts
      JOIN messages m ON m.id = messages_fts.rowid
      JOIN sessions s ON s.key = m.key
      WHERE messages_fts MATCH ? ${role !== 'all' ? 'AND m.role = ?' : ''}
      ORDER BY bm25(messages_fts) LIMIT ?`
    rows = (role === 'all' ? db.prepare(sql).all(match, n) : db.prepare(sql).all(match, role, n)) as unknown as SessionSearchRow[]
  } else {
    // 短词（如两个汉字）走 LIKE 兜底；消息表有上限，速度可接受
    const where = terms.map(() => "m.text LIKE ? ESCAPE '\\'").join(' AND ')
    const sql = `SELECT m.id, m.key, m.role, m.time, m.text, s.title, s.session_id
      FROM messages m JOIN sessions s ON s.key = m.key
      WHERE ${where} ${role !== 'all' ? 'AND m.role = ?' : ''}
      ORDER BY coalesce(m.time, 0) DESC, m.id DESC LIMIT ?`
    const args = terms.map((t) => '%' + t.replace(/[\\%_]/g, '\\$&') + '%')
    rows = (role === 'all'
      ? db.prepare(sql).all(...args, n)
      : db.prepare(sql).all(...args, role, n)) as unknown as SessionSearchRow[]
  }
  return rows.map((r) => ({ ...r, snippet: makeSnippet(r.text, terms) }))
}

interface SessionRow {
  key: string
  session_id: string | null
  title: string | null
  cwd: string | null
  created_at: number | null
  last_time: number | null
  message_count: number
  file_path: string
  size: number
  mtime_ms: number
}

const SESSION_COLS = 'key, session_id, title, cwd, created_at, last_time, message_count, file_path, size, mtime_ms'

export function resolveSession(db: DatabaseSync, ref: string): { found: SessionRow | null; candidates: SessionRow[] } {
  if (!ref) throw new Error('需要会话 id 前缀')
  const rows = db.prepare(`SELECT ${SESSION_COLS} FROM sessions
    WHERE replace(session_id, 'session-', '') LIKE ? OR session_id LIKE ? OR key LIKE ?
    ORDER BY coalesce(last_time, created_at, 0) DESC LIMIT 20`)
    .all(ref + '%', ref + '%', ref + '%') as unknown as SessionRow[]
  if (rows.length === 0) return { found: null, candidates: [] }
  const exact = rows.find((r) => r.session_id === ref || r.key === ref)
  if (exact || rows.length === 1) return { found: exact || rows[0], candidates: rows }
  return { found: null, candidates: rows }
}

export interface IndexedMessageRow {
  id: number
  seq: number | null
  role: 'user' | 'assistant'
  time: number | null
  text: string
}

export function readMessages(
  db: DatabaseSync,
  key: string,
  { limit = 20, offset = 0, role = 'all' }: { limit?: number; offset?: number; role?: string } = {},
): { total: number; rows: IndexedMessageRow[] } {
  if (!['all', 'user', 'assistant'].includes(role)) throw new Error('role 只能是 all / user / assistant')
  const n = Math.max(1, Math.min(200, Number(limit) || 20))
  const off = Math.max(0, Number(offset) || 0)
  const where = role === 'all' ? 'key = ?' : 'key = ? AND role = ?'
  const args = role === 'all' ? [key] : [key, role]
  const total = (db.prepare(`SELECT count(*) AS n FROM messages WHERE ${where}`).get(...args) as { n: number }).n
  const rows = db.prepare(`SELECT id, seq, role, time, text FROM messages WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`)
    .all(...args, n, off) as unknown as IndexedMessageRow[]
  return { total: Number(total), rows }
}

export function getSessionIndexStats(db: DatabaseSync): {
  sessions: number
  messages: number
  sourceBytes: number
  byRole: Record<string, number>
  dbBytes: number
} {
  const s = db.prepare(`SELECT count(*) AS sessions, coalesce(sum(message_count),0) AS message_count,
    coalesce(sum(size),0) AS source_bytes FROM sessions`).get() as
    { sessions: number; message_count: number; source_bytes: number }
  const roles = db.prepare('SELECT role, count(*) AS n FROM messages GROUP BY role').all() as Array<{ role: string; n: number }>
  const pageCount = (db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count
  const pageSize = (db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size
  return {
    sessions: Number(s.sessions),
    messages: Number(s.message_count),
    sourceBytes: Number(s.source_bytes),
    byRole: Object.fromEntries(roles.map((r) => [r.role, Number(r.n)])),
    dbBytes: Number(pageCount) * Number(pageSize),
  }
}

/* ------------------------- 自动同步 ------------------------- */

let autoSyncInflight: Promise<SessionIndexSyncResult> | null = null
let lastAutoAttemptAt = 0

export type AutoSyncOutcome =
  | { ran: true; result: SessionIndexSyncResult }
  | { ran: false; reason: 'throttled' }

export interface AutoSyncOptions {
  root?: string
  db?: string
  force?: boolean
  minIntervalMs?: number
  yieldEvery?: number
  log?: (message: string) => void
}

/**
 * 打开索引库 → 增量同步 → 关库。同一时刻只跑一轮（并发的工具调用共享同一个 Promise），
 * 连续调用按 minIntervalMs 节流（后台定时巡检传 0 表示不节流）。
 * 出错会向上抛，由调用方决定是记日志还是写进工具结果。
 */
export async function autoSyncSessionIndex(opts: AutoSyncOptions = {}): Promise<AutoSyncOutcome> {
  const now = Date.now()
  const minIntervalMs = Math.max(0, opts.minIntervalMs ?? 0)
  if (!opts.force && minIntervalMs > 0 && now - lastAutoAttemptAt < minIntervalMs) {
    return { ran: false, reason: 'throttled' }
  }
  if (autoSyncInflight !== null) return { ran: true, result: await autoSyncInflight }
  lastAutoAttemptAt = now
  const run = (async (): Promise<SessionIndexSyncResult> => {
    const paths = sessionIndexPaths({ root: opts.root, db: opts.db })
    const db = openSessionIndexDb(paths.db)
    try {
      return await syncSessionIndex(db, {
        root: paths.root,
        force: opts.force === true,
        log: opts.log,
        yieldEvery: opts.yieldEvery,
      })
    } finally {
      try { db.close() } catch { /* 关库失败不阻塞 */ }
    }
  })()
  autoSyncInflight = run
  try {
    return { ran: true, result: await run }
  } finally {
    if (autoSyncInflight === run) autoSyncInflight = null
  }
}

export interface AutoSyncLoopOptions extends AutoSyncOptions {
  intervalMs?: number
}

/**
 * 后台自动同步：启动后下一拍先同步一次，之后每 intervalMs 巡检一次（默认 5 分钟）。
 * 返回停止函数；调用方必须挂 ctx.effect，热重载/禁用时清掉定时器。
 * 任何异常都在这里收口，绝不把宿主进程带崩。
 */
export function startSessionIndexAutoSync(opts: AutoSyncLoopOptions = {}): () => void {
  const intervalMs = Math.max(30_000, opts.intervalMs ?? DEFAULT_AUTO_SYNC_INTERVAL_MS)
  let stopped = false
  const runOnce = (): void => {
    if (stopped) return
    void autoSyncSessionIndex({ ...opts, minIntervalMs: 0 })
      .then((outcome) => {
        if (stopped || !outcome.ran) return
        const r = outcome.result
        if (r.rootMissing) {
          opts.log?.(`[meow-memory] 会话索引自动同步：找不到会话目录，旧索引原样保留`)
        } else if (r.failed > 0) {
          opts.log?.(`[meow-memory] 会话索引自动同步：${r.failed} 个会话文件解析失败，其余照常`)
        }
        if (r.indexed + r.updated > 0) {
          opts.log?.(`[meow-memory] 会话索引自动同步：新增 ${r.indexed}、更新 ${r.updated}；库内 ${r.totalSessions} 个会话 / ${r.totalMessages} 条消息`)
        }
      })
      .catch((error: unknown) => {
        if (!stopped) {
          opts.log?.(`[meow-memory] 会话索引自动同步失败（不影响记忆工具）：${error instanceof Error ? error.message : String(error)}`)
        }
      })
  }
  const kickoff = setTimeout(runOnce, 0)
  const timer = setInterval(runOnce, intervalMs)
  if (typeof (kickoff as unknown as { unref?: () => void }).unref === 'function') {
    (kickoff as unknown as { unref: () => void }).unref()
  }
  if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref()
  }
  return () => {
    stopped = true
    clearTimeout(kickoff)
    clearInterval(timer)
  }
}

/* ------------------------- 工具面 ------------------------- */

function fmtTime(ms: number | string | null | undefined): string {
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return '时间未知'
  // 固定按北京时间（东八区）显示，避免受本机时区设置影响
  return new Date(n + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

function shortId(sessionId: string | null | undefined): string {
  return String(sessionId || '').replace(/^session-/, '')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function syncBeforeTool(log?: (message: string) => void): Promise<string> {
  try {
    const outcome = await autoSyncSessionIndex({ minIntervalMs: TOOL_AUTO_SYNC_MIN_INTERVAL_MS, log })
    if (!outcome.ran) return '索引刚同步过。'
    const r = outcome.result
    if (r.rootMissing) return '找不到会话目录，本次结果基于已有索引。'
    return r.failed > 0
      ? `索引已自动同步，其中 ${r.failed} 个会话文件解析失败，结果基于其余会话。`
      : '索引已自动同步到最新。'
  } catch (error) {
    log?.(`会话索引自动同步失败：${errorText(error)}`)
    return `自动同步失败（${errorText(error)}），本次结果基于已有索引。`
  }
}

export function sessionSearchTool(log?: (message: string) => void): ToolDefinition {
  return {
    name: 'memory_session_search',
    description: '用关键词在主人全部历史会话正文里做全文检索（自动增量同步索引）。只收主人和助手说的话，不含推理过程、工具输出和插件注入的系统提示。适合找回“之前聊过什么、主人说过什么、上次做到哪一步”；要看完整上下文用 memory_session_read。多个关键词用空格隔开，要求全部命中。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: '关键词，空格分词、全部命中；单个词至少 1 个字（1–2 字的短词用逐条匹配兜底）' },
        role: { type: 'string', enum: ['all', 'user', 'assistant'], default: 'all', description: 'all=主人和助手都搜；user=只搜主人的原话；assistant=只搜助手回复' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 8, description: '最多返回多少条命中，默认 8' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['note', 'hits'],
        properties: {
          note: { type: 'string' },
          hits: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['session_id', 'title', 'time', 'role', 'snippet'],
              properties: {
                session_id: { type: 'string' },
                title: { type: 'string' },
                time: { type: 'string' },
                role: { type: 'string', enum: ['user', 'assistant'] },
                snippet: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args: unknown, value: unknown) => {
        const v = value as { note: string; hits: Array<{ session_id: string; title: string; time: string; role: string; snippet: string }> }
        const lines = [v.note]
        v.hits.forEach((h, i) => {
          lines.push('')
          lines.push(`[${i + 1}] ${h.time} · ${h.role === 'user' ? '主人' : '助手'} · 会话：${h.session_id}`)
          lines.push(`标题：${h.title}`)
          lines.push(h.snippet)
          lines.push(`看上下文：memory_session_read(session_id="${h.session_id}")`)
        })
        return [{ type: 'text' as const, text: lines.join('\n') }]
      },
    },
    async execute(args: unknown, _exec: ToolRunContext) {
      const a = (args ?? {}) as { query?: unknown; role?: unknown; limit?: unknown }
      const query = typeof a.query === 'string' ? a.query.trim() : ''
      if (!query) throw new Error('查询词不能为空')
      const role = typeof a.role === 'string' ? a.role : 'all'
      const limit = typeof a.limit === 'number' ? a.limit : 8
      const syncNote = await syncBeforeTool(log)
      const paths = sessionIndexPaths()
      let rows: SessionSearchRow[]
      const db = openSessionIndexDb(paths.db)
      try {
        rows = searchMessages(db, { query, role, limit })
      } finally {
        try { db.close() } catch { /* 忽略 */ }
      }
      const hits = rows.map((r) => ({
        session_id: shortId(r.session_id) || r.key,
        title: r.title || '（无标题）',
        time: fmtTime(r.time),
        role: r.role,
        snippet: r.snippet,
      }))
      const note = hits.length > 0
        ? `${syncNote} 命中 ${hits.length} 条。想看某条前后的完整上下文，用 memory_session_read 传 session_id，必要时调大 limit。`
        : `${syncNote} 没有找到包含「${query}」的消息。`
      return { note, hits }
    },
    presentCall(args: unknown): { card: 'generic'; title: string; kind: 'read' } {
      const q = (args as { query?: unknown } | null | undefined)?.query
      return { card: 'generic', title: `检索历史会话：${String(q ?? '')}`, kind: 'read' }
    },
  }
}

export function sessionReadTool(log?: (message: string) => void): ToolDefinition {
  return {
    name: 'memory_session_read',
    description: '读取历史会话的原文消息（自动增量同步索引）。用会话 id 前缀定位（从 memory_session_search 结果里拿）；返回主人和助手说的话，可按角色过滤、用 offset/limit 分页。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['session_id'],
      properties: {
        session_id: { type: 'string', description: '会话 id 或其前缀（带不带 session- 前缀都行）' },
        role: { type: 'string', enum: ['all', 'user', 'assistant'], default: 'all', description: 'all=全部；user=只看主人；assistant=只看助手' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: '本次最多返回多少条消息，默认 20' },
        offset: { type: 'integer', minimum: 0, default: 0, description: '从第几条开始（0 起），用于翻页' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['note', 'found', 'total', 'session_id', 'title', 'cwd', 'messages', 'candidates'],
        properties: {
          note: { type: 'string' },
          found: { type: 'boolean' },
          total: { type: 'integer' },
          session_id: { type: 'string' },
          title: { type: 'string' },
          cwd: { type: 'string' },
          messages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['role', 'time', 'text'],
              properties: {
                role: { type: 'string', enum: ['user', 'assistant'] },
                time: { type: 'string' },
                text: { type: 'string' },
              },
            },
          },
          candidates: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['session_id', 'title', 'time', 'message_count'],
              properties: {
                session_id: { type: 'string' },
                title: { type: 'string' },
                time: { type: 'string' },
                message_count: { type: 'integer' },
              },
            },
          },
        },
      },
      render: (_args: unknown, value: unknown) => {
        const v = value as {
          note: string
          found: boolean
          total: number
          session_id: string
          title: string
          cwd: string
          messages: Array<{ role: string; time: string; text: string }>
          candidates: Array<{ session_id: string; title: string; time: string; message_count: number }>
        }
        const lines = [v.note]
        if (!v.found) {
          v.candidates.forEach((c, i) => {
            lines.push(`${i + 1}. ${c.session_id} · ${c.time} · ${c.message_count} 条 · ${c.title}`)
          })
          return [{ type: 'text' as const, text: lines.join('\n') }]
        }
        lines.push(`会话：${v.title}（${v.session_id}）`)
        lines.push(`目录：${v.cwd || '未知'}`)
        for (const m of v.messages) {
          lines.push('')
          lines.push(`[${m.role === 'user' ? '主人' : '助手'} · ${m.time}]`)
          lines.push(m.text)
        }
        return [{ type: 'text' as const, text: lines.join('\n') }]
      },
    },
    async execute(args: unknown, _exec: ToolRunContext) {
      const a = (args ?? {}) as { session_id?: unknown; role?: unknown; limit?: unknown; offset?: unknown }
      const ref = typeof a.session_id === 'string' ? a.session_id.trim() : ''
      if (!ref) throw new Error('session_id 不能为空')
      const role = typeof a.role === 'string' ? a.role : 'all'
      const limit = typeof a.limit === 'number' ? a.limit : 20
      const offset = typeof a.offset === 'number' ? a.offset : 0
      const syncNote = await syncBeforeTool(log)
      const paths = sessionIndexPaths()
      const db = openSessionIndexDb(paths.db)
      try {
        const { found, candidates } = resolveSession(db, ref)
        const candidateOut = candidates.map((c) => ({
          session_id: shortId(c.session_id) || c.key,
          title: c.title || '（无标题）',
          time: fmtTime(c.last_time || c.created_at),
          message_count: Number(c.message_count),
        }))
        if (!found) {
          return {
            note: candidateOut.length > 0
              ? `${syncNote} 「${ref}」匹配到多个会话，请把前缀写长一点（候选列在下面）。`
              : `${syncNote} 找不到匹配「${ref}」的会话。`,
            found: false,
            total: 0,
            session_id: '',
            title: '',
            cwd: '',
            messages: [],
            candidates: candidateOut.slice(0, 10),
          }
        }
        const { total, rows } = readMessages(db, found.key, { limit, offset, role })
        const startAt = Math.max(0, Number(offset) || 0)
        const note = rows.length > 0
          ? `${syncNote} 共 ${total} 条，本次显示从第 ${startAt + 1} 条开始的 ${rows.length} 条（用 offset=${startAt + rows.length} 接着翻）。`
          : total === 0
            ? `${syncNote} 这个会话${role === 'all' ? '' : '按当前角色筛选后'}没有可显示的消息。`
            : `${syncNote} 共 ${total} 条，offset=${startAt} 已超出范围。`
        return {
          note,
          found: true,
          total,
          session_id: shortId(found.session_id) || found.key,
          title: found.title || '（无标题）',
          cwd: found.cwd || '',
          messages: rows.map((m) => ({
            role: m.role,
            time: fmtTime(m.time),
            text: m.text,
          })),
          candidates: [],
        }
      } finally {
        try { db.close() } catch { /* 忽略 */ }
      }
    },
    presentCall(args: unknown): { card: 'generic'; title: string; kind: 'read' } {
      const sid = (args as { session_id?: unknown } | null | undefined)?.session_id
      return { card: 'generic', title: `查看历史会话：${String(sid ?? '')}`, kind: 'read' }
    },
  }
}

/** 由 index.ts 在 apply 期调用，沿用现有的撞名降级/注销机制。 */
export function registerSessionTools(
  register: (t: ToolDefinition) => void,
  log?: (message: string) => void,
): void {
  register(sessionSearchTool(log))
  register(sessionReadTool(log))
}
