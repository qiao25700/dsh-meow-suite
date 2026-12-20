/**
 * meow-starmap —— 记忆星图。
 *
 * 数据源是 meow-memory 的 SQLite 记忆库（<workspace>/.dsh-meow/memory.db），
 * 不是历史对话原文。星点 = 一条记忆；外形/聚类 = 记忆层级（七个星系）；
 * 大小 = importance。只读打开，绝不写入；路由仅放行回环地址。
 */

import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'meow-starmap'
export const inject = ['webServer']

const API_PREFIX = '/plugins/meow-starmap'
const STARS_MAX = 900
const CACHE_MS = 15000

const 层 = [
  { key: 'project', 名: '项目', 色: 0x4a90d9 },
  { key: 'lesson', 名: '经验', 色: 0xe0543c },
  { key: 'fact', 名: '事实', 色: 0x3fb98c },
  { key: 'topic', 名: '话题', 色: 0x9b6bff },
  { key: 'user', 名: '主人', 色: 0xffa25c },
  { key: 'rules', 名: '准则', 色: 0xe8c33c },
  { key: 'soul', 名: '灵魂', 色: 0xe06ba8 },
]

let cache = { at: 0, file: '', entries: null, mtime: 0 }

/**
 * 主机进程的 cwd 是 profiles/<名字>，不是会话工作区，所以直接 join(cwd) 会读到别的空库。
 * 做法：候选路径全找出来，按文件体积取最大的那个（真正的记忆库必然最大）。
 * shortcut: 只扫 .dsh-meow/memory.db 这一个名字、只扫固定几个根；换位置或改名要回来加根。
 */
function 收候选(root, 深, 袋) {
  if (深 < 0 || !root) return
  let list = []
  try { list = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const d of list) {
    const p = path.join(root, d.name)
    try {
      if (d.isDirectory()) { if (深 > 0) 收候选(p, 深 - 1, 袋) }
      else if (d.name === 'memory.db' && /[\\/]\.dsh-meow[\\/]/.test(p)) 袋.add(p)
    } catch {}
  }
}

function dbCandidates(config) {
  const 袋 = new Set()
  if (config && typeof config.dbPath === 'string' && config.dbPath) 袋.add(config.dbPath)
  for (const env of [process.env.MEOW_MEMORY_DB, process.env.DSH_MEOW_DB]) if (env) 袋.add(env)
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir()
  const 根 = [process.cwd(), home, path.join(home, '.dsh'), process.env.DSH_WORKSPACE || '']
  // 额外扫描根：用 MEOW_STARMAP_ROOTS 传（path.delimiter 分隔），发布版不写死任何本机路径。
  for (const extra of String(process.env.MEOW_STARMAP_ROOTS || '').split(path.delimiter)) if (extra) 根.push(extra)
  for (const r of 根) if (r) 袋.add(path.join(r, ".dsh-meow", "memory.db"))
  for (const r of 根) if (r) 收候选(r, 3, 袋)
  收候选(path.join(home, '.dsh', 'profiles'), 4, 袋)
  return [...袋]
}

/** 体积最大 = 记忆最多的库；返回 {file, size, mtime} 或 null */
function 挑库(config) {
  let best = null
  for (const file of dbCandidates(config)) {
    try {
      if (!fs.existsSync(file)) continue
      const st = fs.statSync(file)
      if (!best || st.size > best.size) best = { file, size: st.size, mtime: st.mtimeMs }
    } catch {}
  }
  return best
}

/** keywords 字段是 JSON 数组字符串，个别行是逗号串；统一成去重后的数组 */
function 解析关键词(raw) {
  if (!raw) return []
  let arr = null
  try {
    const j = JSON.parse(raw)
    if (Array.isArray(j)) arr = j
  } catch { /* 不是 JSON，按逗号串处理 */ }
  if (!arr) arr = String(raw).split(/[,，;；|]/)
  const 袋 = new Set()
  for (const k of arr) {
    const s = String(k == null ? '' : k).trim()
    if (s && s.length <= 24) 袋.add(s)
  }
  return [...袋].slice(0, 16)
}

function loadEntries(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  const out = []
  try {
    for (const meta of 层) {
      let rows = []
      try {
        rows = db.prepare('select * from "' + meta.key + '"').all()
      } catch { continue }
      for (const r of rows) {
        const content = typeof r.content === 'string' ? r.content : ''
        if (!content) continue
        out.push({
          id: r.id, level: meta.key, levelName: meta.名,
          content, title: r.title || '', project: r.project || '未归类',
          importance: Number(r.importance) || 1,
          status: r.status || 'active',
          keywords: r.keywords || '',
          kwList: 解析关键词(r.keywords),
          hit: Number(r.hit_count) || 0,
          lastAccess: Number(r.last_accessed_at) || 0,
          refutedBy: r.refuted_by || '',
          created: Number(r.created_at) || 0,
          updated: Number(r.updated_at) || Number(r.created_at) || 0,
        })
      }
    }
  } finally {
    try { db.close() } catch { /* ignore */ }
  }
  return out
}

function entries(config) {
  const now = Date.now()
  if (cache.entries && now - cache.at < CACHE_MS) return cache.entries
  const best = 挑库(config)
  if (!best) {
    if (cache.entries) return cache.entries
    return []
  }
  if (!cache.entries || cache.file !== best.file || cache.mtime !== best.mtime) {
    cache = { at: now, file: best.file, entries: loadEntries(best.file), mtime: best.mtime }
  } else {
    cache.at = now
  }
  return cache.entries
}

// ── 人设：读写 ~/.dsh/AGENTS.md 里的「## 人设」段 ──
const 人设头 = '## 人设'

function 人设文件() {
  const home = process.env.USERPROFILE || os.homedir()
  return path.join(home, '.dsh', 'AGENTS.md')
}

function 读人设() {
  const file = 人设文件()
  let 文 = ''
  try { 文 = fs.readFileSync(file, 'utf8') } catch { return '' }
  const 行 = 文.split(/\r?\n/)
  const 起 = 行.findIndex((l) => l.startsWith(人设头))
  if (起 < 0) return ''
  let 止 = 行.length
  for (let i = 起 + 1; i < 行.length; i++) if (/^##\s/.test(行[i])) { 止 = i; break }
  return 行.slice(起, 止).join('\n').replace(/\s+$/, '')
}

function 写人设(text) {
  const file = 人设文件()
  const 旧 = fs.readFileSync(file, 'utf8')
  const BOM = 旧.startsWith('\uFEFF') ? '\uFEFF' : ''
  const 文 = BOM ? 旧.slice(1) : 旧
  const 行 = 文.split(/\r?\n/)
  const 起 = 行.findIndex((l) => l.startsWith(人设头))
  if (起 < 0) throw new Error('AGENTS.md 里找不到「' + 人设头 + '」段')
  let 止 = 行.length
  for (let i = 起 + 1; i < 行.length; i++) if (/^##\s/.test(行[i])) { 止 = i; break }
  const 新行 = String(text).replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n')
  const 出 = 行.slice(0, 起).concat(新行, 行.slice(止)).join('\n')
  const 临时 = file + '.starmap-tmp'
  fs.writeFileSync(临时, BOM + 出, 'utf8')
  fs.renameSync(临时, file)
  return 出.length
}

function 读请求体(req, 上限 = 1 << 20) {
  return new Promise((resolve, reject) => {
    let n = 0
    const 片 = []
    req.on('data', (c) => {
      n += c.length
      if (n > 上限) { reject(new Error('请求体过大')); req.destroy(); return }
      片.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(片).toString('utf8')))
    req.on('error', reject)
  })
}

function 活(rows) {
  return rows.filter((r) => r.status !== 'archived')
}

/** 激活度：重要度 45% + 召回频次 30% + 新鲜度 25%（纯 JS 算：SQLite 构建不保证带 ln/exp） */
function 热度(e, now) {
  const 参 = e.lastAccess || e.created || e.updated || now
  const 天 = Math.max(0, (now - 参) / 864e5)
  const 新 = Math.exp(-天 / 30)
  const 频 = Math.min(1, Math.log1p(e.hit || 0) / Math.log(11))
  const 重 = Math.min(1, (e.importance || 1) / 4)
  return 0.45 * 重 + 0.3 * 频 + 0.25 * 新
}

/** 关键词共现连线：倒排 → 两两共现 → 权重 = 共现数 / sqrt(两个星的词数)，太泛的词（>5% 的星）直接跳过 */
function 造连线(stars, 边上限 = 1600) {
  const n = stars.length
  if (n < 2) return []
  const 倒排 = new Map()
  for (let i = 0; i < n; i++) {
    for (const k of stars[i].kw || []) {
      const 列 = 倒排.get(k)
      if (列) 列.push(i)
      else 倒排.set(k, [i])
    }
  }
  const 太泛 = Math.max(8, Math.ceil(n * 0.05))
  const 共现 = new Map()
  for (const [, ids] of 倒排) {
    if (ids.length < 2 || ids.length > 太泛) continue
    const 列 = ids.length > 40 ? ids.slice(0, 40) : ids
    for (let a = 0; a < 列.length; a++) {
      for (let b = a + 1; b < 列.length; b++) {
        const key = 列[a] * 4096 + 列[b]
        共现.set(key, (共现.get(key) || 0) + 1)
      }
    }
  }
  const 词数 = stars.map((s) => Math.max(1, (s.kw || []).length))
  const 排 = []
  for (const [key, 共享] of 共现) {
    const a = Math.floor(key / 4096)
    const b = key % 4096
    const w = 共享 / Math.sqrt(词数[a] * 词数[b])
    if (w >= 0.15) 排.push([a, b, w])
  }
  排.sort((p, q) => q[2] - p[2])
  const 度 = new Uint8Array(n)
  const 出 = []
  for (const [a, b, w] of 排) {
    if (度[a] >= 4 || 度[b] >= 4) continue
    度[a] += 1
    度[b] += 1
    出.push([a, b, Math.round(w * 100) / 100])
    if (出.length >= 边上限) break
  }
  return 出
}

/** 检索用词元：中文按字切 bigram（无分词器），英文/数字按词，另把整段中文也算一个词提高精确命中 */
function 词元(s) {
  const 出 = []
  const 文 = String(s || '').toLowerCase()
  for (const w of 文.match(/[a-z0-9][a-z0-9_+#.\-]{1,}/g) || []) 出.push(w)
  for (const 段 of 文.split(/[^\u4e00-\u9fa5]+/)) {
    if (!段) continue
    if (段.length === 1) { 出.push(段); continue }
    for (let i = 0; i + 1 < 段.length; i++) 出.push(段.slice(i, i + 2))
    if (段.length >= 3) 出.push(段)
  }
  return 出
}

/** BM25 索引（几千条量级，内存里建一次，随库 mtime 变化重建） */
function 造检索索引(all) {
  const 列 = []
  const df = new Map()
  for (const e of all) {
    const 原 = (e.content || '') + ' ' + (e.title || '') + ' ' + (e.keywords || '')
    const 词 = 词元(原)
    const tf = new Map()
    for (const w of 词) tf.set(w, (tf.get(w) || 0) + 1)
    for (const w of tf.keys()) df.set(w, (df.get(w) || 0) + 1)
    列.push({ e, tf, dl: 词.length })
  }
  const 均 = 列.reduce((n, x) => n + x.dl, 0) / Math.max(1, 列.length)
  return { 列, df, 均, 数: 列.length }
}

function 检索(index, q, k) {
  const { 列, df, 均, 数 } = index
  const 问 = [...new Set(词元(q))]
  if (!问.length) return []
  const k1 = 1.2
  const b = 0.75
  const 排 = []
  for (const x of 列) {
    let s = 0
    for (const w of 问) {
      const tf = x.tf.get(w)
      if (!tf) continue
      const d = df.get(w) || 0
      s += Math.log(1 + (数 - d + 0.5) / (d + 0.5)) * (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * x.dl) / (均 || 1)))
    }
    if (s > 0) 排.push({ s, x })
  }
  排.sort((p, q2) => q2.s - p.s)
  return 排.slice(0, k)
}

function starPayload(config, limit, asOf = 0) {
  const now = Date.now()
  let all = 活(entries(config))
  // as-of 回放：像某天那样看——当天之前就已存在的，加上当天仍活着（未归档或归档时间晚于 T）的
  if (asOf > 0) {
    all = all.filter((e) => e.created <= asOf && (e.status !== 'archived' || e.updated > asOf))
  }
  all = all.sort((a, b) => b.updated - a.updated)
  const n = all.length
  const cap = Math.min(limit, STARS_MAX, n)
  const step = n > cap ? n / cap : 1
  const stars = []
  for (let k = 0; k < cap; k++) {
    const e = all[Math.floor(k * step)]
    const text = e.content.replace(/\s+/g, ' ').trim()
    stars.push({
      i: k,
      role: (e.level === 'user' || e.level === 'soul' || e.level === 'rules') ? 'user' : 'assistant',
      time: e.updated,
      session: e.project,
      sessionTitle: e.project,
      title: text.slice(0, 40),
      text: text.slice(0, 240),
      level: e.level,
      levelName: e.levelName,
      importance: e.importance,
      status: e.status,
      id: e.id,
      heat: Math.round(热度(e, now) * 1000) / 1000,
      hit: e.hit || 0,
      mag: Math.min(1, 0.34 + 0.16 * e.importance + Math.log10(1 + text.length) / 12),
      kw: e.kwList && e.kwList.length ? e.kwList.slice(0, 10) : undefined,
    })
  }
  const 连线 = 造连线(stars)
  const 位图 = new Map()
  for (let i = 0; i < stars.length; i++) 位图.set(stars[i].id, i)
  const 推翻 = []
  for (const e of all) {
    if (!e.refutedBy) continue
    const a = 位图.get(e.id)
    const b = 位图.get(e.refutedBy)
    if (a !== undefined && b !== undefined && a !== b) 推翻.push([a, b])
  }
  for (const s of stars) delete s.kw
  const 计数 = {}
  for (const e of all) 计数[e.levelName] = (计数[e.levelName] || 0) + 1
  const 项目 = new Map()
  for (const e of all) {
    const cur = 项目.get(e.project) || { key: e.project, title: e.project, count: 0, lastTime: 0 }
    cur.count += 1
    cur.lastTime = Math.max(cur.lastTime, e.updated)
    项目.set(e.project, cur)
  }
  return {
    ok: true, total: n, sampled: stars.length, asOf: asOf || 0,
    topics: { 计数, 未命中: 0, 噪音: 0, 合计: n },
    stars,
    links: 连线,
    refuted: 推翻,
    sessions: [...项目.values()].sort((a, b) => b.lastTime - a.lastTime),
  }
}

function writeJson(res, code, body) {
  try {
    const s = JSON.stringify(body)
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(s)
  } catch { /* ignore */ }
}

function isLoopback(req) {
  const a = (req && req.socket && req.socket.remoteAddress) || ''
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'
}

function query(url) {
  const out = {}
  const qs = String(url || '').split('?')[1] || ''
  for (const part of qs.split('&')) {
    if (!part) continue
    const i = part.indexOf('=')
    const k = i < 0 ? part : part.slice(0, i)
    const v = i < 0 ? '' : part.slice(i + 1)
    out[decodeURIComponent(k)] = decodeURIComponent(v)
  }
  return out
}

function clampInt(v, d, lo, hi) {
  const n = Number.parseInt(v, 10)
  if (!Number.isFinite(n)) return d
  return Math.min(hi, Math.max(lo, n))
}

const ASSETS_DIR = (() => {
  try {
    const raw = decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')
    return path.join(path.dirname(raw), 'assets')
  } catch { return '' }
})()

/* ---------------- 静态资源：3D 模型 / three.js / 贴图 ----------------
 * prefix 路由在 /media/ 下会被 DSH web server 截走（返回空 body 的 404），
 * 所以和 fish-memory 一样按文件名逐条挂 exact 路由。 */
const ASSET_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  glb: 'model/gltf-binary',
  js: 'text/javascript; charset=utf-8',
  html: 'text/html; charset=utf-8',
}

/** 流式发送文件区间：65MB 的 GLB 不能整个读进内存 */
function pipeFile(file, res, { start, end }) {
  if (res.writableEnded) return
  const stream = fs.createReadStream(file, { start, end })
  stream.on('error', () => { try { res.destroy() } catch { /* ignore */ } })
  if (typeof res.on === 'function') res.on('close', () => { try { stream.destroy() } catch { /* ignore */ } })
  if (typeof stream.pipe === 'function' && typeof res.write === 'function' && typeof res.once === 'function') stream.pipe(res)
  else {
    stream.on('data', (c) => { try { res.write(c) } catch { /* ignore */ } })
    stream.on('end', () => { try { res.end() } catch { /* ignore */ } })
  }
}

/** 读文件 + 处理 Range（大 GLB 必须支持分块） */
function serveAsset(name) {
  return (req, res) => {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) { writeJson(res, 400, { ok: false, error: 'bad asset name' }); return }
    const file = path.join(ASSETS_DIR, name)
    let st
    try { st = fs.statSync(file) } catch { writeJson(res, 404, { ok: false, error: 'not found' }); return }
    const total = st.size
    const type = ASSET_TYPES[name.toLowerCase().split('.').pop()] || 'application/octet-stream'
    if (res.writableEnded) return
    const etag = `"${total.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`
    const 长效 = ['glb', 'js', 'png', 'webp', 'jpg', 'jpeg'].includes(name.toLowerCase().split('.').pop())
    const cacheHint = 长效 ? 'public, max-age=31536000, immutable' : 'no-cache'
    const inm = req.headers && (req.headers['if-none-match'] || req.headers['If-None-Match'])
    if (inm && inm === etag && !(req.headers && req.headers.range)) {
      res.writeHead(304, { etag, 'cache-control': cacheHint }); res.end(); return
    }
    const range = req.headers && req.headers.range
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      if (m) {
        let start = m[1] ? parseInt(m[1], 10) : 0
        let end = m[2] ? parseInt(m[2], 10) : total - 1
        if (Number.isNaN(start) || start < 0) start = 0
        if (Number.isNaN(end) || end >= total) end = total - 1
        if (start > end) { res.writeHead(416, { 'content-range': `bytes */${total}` }); res.end(); return }
        res.writeHead(206, {
          'content-type': type, 'content-range': `bytes ${start}-${end}/${total}`,
          'accept-ranges': 'bytes', 'content-length': end - start + 1,
          'cache-control': cacheHint, etag,
        })
        pipeFile(file, res, { start, end }); return
      }
    }
    res.writeHead(200, {
      'content-type': type, 'content-length': total, 'accept-ranges': 'bytes',
      'referrer-policy': 'no-referrer', 'cache-control': cacheHint, etag,
    })
    pipeFile(file, res, { start: 0, end: total - 1 })
  }
}

/** 扫 assets 目录生成 exact 路由（启动时扫一次，新加文件要重启） */
const ASSET_ROUTES = (() => {
  let names = []
  try { names = fs.readdirSync(ASSETS_DIR).filter((n) => ASSET_TYPES[n.toLowerCase().split('.').pop()]) } catch { names = [] }
  return names.map((n) => ({ kind: 'exact', path: API_PREFIX + '/media/' + n, handler: serveAsset(n) }))
})()

function buildRoutes(config) {
  const routes = [
    {
      kind: 'exact', path: API_PREFIX + '/stars',
      handler(req, res) {
        try {
          const q = query(req.url)
          const asOf = clampInt(q.asOf, 0, 0, 1e15)
          writeJson(res, 200, starPayload(config, clampInt(q.limit, STARS_MAX, 1, STARS_MAX), asOf))
        }
        catch (e) { writeJson(res, 500, { ok: false, error: String(e && e.message) }) }
      },
    },
    {
      kind: 'exact', path: API_PREFIX + '/status',
      handler(req, res) {
        try {
          const all = 活(entries(config))
          writeJson(res, 200, {
            ok: true, ready: true,
            db: cache.file || '',
            dbBytes: cache.file ? fs.statSync(cache.file).size : 0,
            sessions: new Set(all.map((e) => e.project)).size,
            messages: all.length,
            chars: all.reduce((n, e) => n + e.content.length, 0),
            lastUpdate: all.reduce((n, e) => Math.max(n, e.updated), 0),
          })
        } catch (e) { writeJson(res, 500, { ok: false, error: String(e && e.message) }) }
      },
    },
    {
      kind: 'exact', path: API_PREFIX + '/sessions',
      handler(req, res) {
        try { writeJson(res, 200, { ok: true, sessions: starPayload(config, STARS_MAX).sessions }) }
        catch (e) { writeJson(res, 500, { ok: false, error: String(e && e.message) }) }
      },
    },
    {
      kind: 'exact', path: API_PREFIX + '/star',
      handler(req, res) {
        try {
          const payload = starPayload(config, STARS_MAX)
          const i = clampInt(query(req.url).i, -1, -1, 1e9)
          const all = 活(entries(config)).sort((a, b) => b.updated - a.updated)
          const step = all.length > payload.sampled && payload.sampled ? all.length / payload.sampled : 1
          const e = i >= 0 ? all[Math.floor(i * step)] : null
          if (!e) { writeJson(res, 200, { ok: false, error: 'not found' }); return }
          let kw = []
          try { kw = JSON.parse(e.keywords || '[]') } catch { kw = [] }
          writeJson(res, 200, {
            ok: true, i,
            role: (e.level === 'user' || e.level === 'soul' || e.level === 'rules') ? 'user' : 'assistant',
            time: e.updated, session: e.project, sessionTitle: e.project,
            text: e.content, levelName: e.levelName, importance: e.importance, keywords: kw,
          })
        } catch (e) { writeJson(res, 500, { ok: false, error: String(e && e.message) }) }
      },
    },
    {
      kind: 'exact', path: API_PREFIX + '/search',
      handler(req, res) {
        try {
          const q = String(query(req.url).q || '').trim()
          if (!q) { writeJson(res, 200, { ok: true, query: q, hits: [] }); return }
          const k = clampInt(query(req.url).k, 10, 1, 50)
          const all = 活(entries(config))
          if (!cache.索引) cache.索引 = 造检索索引(all)
          const hits = 检索(cache.索引, q, k).map(({ s, x }) => ({
            score: Math.round(s * 100) / 100,
            role: 'assistant',
            time: x.e.updated,
            session: x.e.project,
            level: x.e.level,
            levelName: x.e.levelName,
            id: x.e.id,
            importance: x.e.importance,
            text: x.e.content.slice(0, 800),
          }))
          writeJson(res, 200, { ok: true, query: q, hits })
        } catch (e) { writeJson(res, 500, { ok: false, error: String(e && e.message) }) }
      },
    },
    {
      kind: 'exact', path: API_PREFIX + '/messages',
      handler(req, res) {
        try {
          const limit = clampInt(query(req.url).limit, 30, 1, 200)
          const items = 活(entries(config))
            .sort((a, b) => b.updated - a.updated).slice(0, limit)
            .map((e) => ({ role: 'assistant', time: e.updated, session: e.project, text: e.content.slice(0, 600) }))
          writeJson(res, 200, { ok: true, items })
        } catch (e) { writeJson(res, 500, { ok: false, error: String(e && e.message) }) }
      },
    },
    {
      kind: 'exact', path: API_PREFIX + '/persona',
      async handler(req, res) {
        try {
          if (req.method === 'PUT' || req.method === 'POST') {
            const 原 = await 读请求体(req)
            let 文 = ''
            try { 文 = String((JSON.parse(原 || '{}') || {}).text || '') } catch { 文 = String(原 || '') }
            if (!文.trim()) { writeJson(res, 400, { ok: false, error: '人设不能为空' }); return }
            写人设(文)
            writeJson(res, 200, { ok: true, syncedYaml: false, bytes: 文.length })
            return
          }
          writeJson(res, 200, { ok: true, text: 读人设(), file: 人设文件() })
        } catch (e) { writeJson(res, 500, { ok: false, error: String(e && e.message) }) }
      },
    },
    ...ASSET_ROUTES,
  ]
  return routes.map((r) => ({
    ...r,
    handler(req, res) {
      if (!isLoopback(req)) { writeJson(res, 403, { ok: false, error: 'loopback only' }); return }
      r.handler(req, res)
    },
  }))
}

export function apply(ctx, config = {}) {
  const log = (level, ...args) => {
    try { const fn = ctx && typeof ctx[level] === 'function' ? ctx[level] : null; if (fn) fn.call(ctx, '[meow-starmap]', ...args) } catch { /* ignore */ }
  }
  const disposeAll = []
  const routes = buildRoutes(config)
  for (const route of routes) {
    try {
      const dispose = ctx.webServer.register(route)
      if (typeof dispose === 'function') disposeAll.push(dispose)
    } catch (e) { log('warn', 'route register failed ' + route.path + ': ' + (e && e.message)) }
  }
  ctx.effect(() => () => {
    for (const dispose of disposeAll) { try { dispose() } catch { /* ignore */ } }
  }, 'meow-starmap: routes')
  log('info', 'mounted ' + routes.length + ' routes')
}
