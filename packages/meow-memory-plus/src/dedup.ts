// ── 写入时同义合并（借自 Mem0 的两阶段去重）─────────────────────────────────
// 旧版只用 bigram Jaccard ≥0.8 判定重复：实测 1073 条真实记忆里最高只有 0.478，
// 一对都命不中——中文同义改写（换词、换语序、长短不一）在 Jaccard 下根本不相似。
// 现在三路判据任一成立即视为同一事实：
//   ① 词频 TF 余弦 ≥0.55 且关键词重叠 ≥3；
//   ② 余弦 ≥0.72 且单向覆盖 ≥0.6；
//   ③ 单向覆盖 ≥0.78。
// 判为同一事实后再决定内容取谁（避免把同义改写整段追加成「旧。；另：新」）：
//   新覆盖旧 ≥0.9 → 用新的；新被旧覆盖 ≥0.5 → 留旧的；否则追加「；另：」，
//   超 700 字截断。跨 project 不合并（由调用方跳过）。
//
// shortcut: 阈值由 1073 条真实记忆的分布标定，未做在线 A/B；样本再翻倍应重跑
// D:\大肥鱼工作日记\generated\dup-calib 下的标定脚本重定阈值。
import { tokenize } from './bm25.js'

export const DEDUP_COS = 0.55
export const DEDUP_KW = 3
export const DEDUP_STRONG_COS = 0.72
export const DEDUP_STRONG_COV = 0.6
export const DEDUP_COV_ONLY = 0.78

export type DupPair = { hit: boolean; cos: number; covOld: number; covNew: number; kw: number }

/** 词频表（余弦用词频而非集合：Set 去重会把重复词的分量抹平，实测同一对文本从 0.611 掉到 0.534）。 */
export function dupTfMap(tokens: string[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1)
  return m
}

/** 词频余弦相似度。 */
export function dupCos(ta: string[], tb: string[]): number {
  const ma = dupTfMap(ta)
  const mb = dupTfMap(tb)
  let dot = 0
  let na = 0
  let nb = 0
  for (const [t, c] of ma) {
    na += c * c
    const d = mb.get(t)
    if (d) dot += c * d
  }
  for (const c of mb.values()) nb += c * c
  return !na || !nb ? 0 : dot / Math.sqrt(na * nb)
}

/** target 有多少比例被 against 覆盖（单向覆盖，惩罚「重复的废话拼长文」）。 */
export function dupCov(target: Set<string>, against: Set<string>): number {
  if (!target.size) return 0
  let inter = 0
  for (const t of target) if (against.has(t)) inter++
  return inter / target.size
}

/** 关键词重叠数（精确相同，或长词包含短词——「部署」也算进「部署流程」）。 */
export function dupKwOverlap(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): number {
  const A = (a ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean)
  const B = (b ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean)
  let n = 0
  for (const x of A) {
    for (const y of B) {
      if (x === y || (x.length >= 4 && y.includes(x)) || (y.length >= 4 && x.includes(y))) {
        n++
        break
      }
    }
  }
  return n
}

/** 三路判据合成：返回是否同一事实 + 打分细节（测试与排障用）。 */
export function dupPairScore(
  oldContent: string,
  newContent: string,
  oldKeywords: readonly string[] | null | undefined,
  newKeywords: readonly string[] | null | undefined,
): DupPair {
  const la = tokenize(oldContent)
  const lb = tokenize(newContent)
  const ta = new Set(la)
  const tb = new Set(lb)
  const cos = dupCos(la, lb)
  const covOld = dupCov(ta, tb)
  const covNew = dupCov(tb, ta)
  const kw = dupKwOverlap(oldKeywords, newKeywords)
  const hit =
    (cos >= DEDUP_COS && kw >= DEDUP_KW) ||
    (cos >= DEDUP_STRONG_COS && Math.max(covOld, covNew) >= DEDUP_STRONG_COV) ||
    Math.max(covOld, covNew) >= DEDUP_COV_ONLY
  return { hit, cos, covOld, covNew, kw }
}

/** 合并后的正文：别把同义改写拼成「旧。；另：新」，也别让长文靠重复刷覆盖度。 */
export function dupMergedContent(oldContent: string, newContent: string): string {
  const ta = new Set(tokenize(oldContent))
  const tb = new Set(tokenize(newContent))
  const covOld = dupCov(ta, tb)
  const covNew = dupCov(tb, ta)
  if (covOld >= 0.9) return newContent // 新句几乎覆盖旧句：以新句为准（措辞更新鲜）
  if (covNew >= 0.5) return oldContent // 新句一半以上是旧句的复述：旧句更全，别追加
  if (oldContent.includes(newContent)) return oldContent
  const head = String(oldContent).replace(/[\u3002\uFF1B;\uFF0C,\s]+$/, '')
  const joined = `${head}；另：${newContent}`
  return joined.length <= 700 ? joined : `${head}；另：${newContent.slice(0, 180)}…`
}

/** 关键词并集去重（大小写不敏感），上限 13 个——检索靠它，太多等于没有关键词。 */
export function dupMergeKeywords(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): string[] {
  const out: string[] = []
  for (const k of [...(a ?? []), ...(b ?? [])]) {
    const v = String(k).trim()
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v)
  }
  return out.slice(0, 13)
}