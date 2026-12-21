// 同义合并（src/dedup.ts）的回归测试。跑法：npm test（先 build 出 lib/dedup.js）。
// 这些用例是从 1073 条真实记忆的标定结果里固化下来的最小集：真重复必须合并、
// 形似但不同必须分开、合并内容不能把同义改写拼成「旧。；另：新」。
import assert from 'node:assert/strict'
import { dupMergedContent, dupMergeKeywords, dupPairScore, DEDUP_COS, DEDUP_STRONG_COS, DEDUP_COV_ONLY } from '../lib/dedup.js'

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log(`  ok  ${name}`)
  } catch (err) {
    fail++
    console.log(`  FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// 真重复：措辞不同，但说的是同一件事 → 应判同一事实
const dupCases = [
  {
    name: 'dsh-postboot 同义改写',
    old: 'dsh-postboot 是重启后的 14 项体检脚本，有 FAIL 先修再干活。',
    new: 'dsh-postboot 脚本：重启后跑 14 项体检，有 FAIL 先修再干活。',
    kwOld: ['dsh-postboot', '重启', '体检', '脚本'],
    kwNew: ['dsh-postboot', '重启', '体检', '脚本'],
  },
  {
    name: 'qwen-image 2K 参数（整句同义改写）',
    old: 'qwen-image 要 2K 必须传 size="2048*2048"；image_size="2K" 会被忽略，静默返回 1024×1024。',
    new: 'qwen-image 出 2K 只能靠 size="2048*2048"，image_size 传「2K」会被静默吞掉，回来的是 1024×1024。',
    kwOld: ['qwen-image', '2K', 'size', 'image_size', '计费'],
    kwNew: ['qwen-image', '2K', 'size', 'image_size'],
  },
  {
    name: '同一结论的短句重复',
    old: '插件的记忆库按工作区路径定位，挪走 workspace 就丢记忆。',
    new: '记忆库跟着工作区路径走，workspace 一挪记忆就丢。',
    kwOld: ['记忆库', '工作区', 'workspace', '路径'],
    kwNew: ['记忆库', '工作区', 'workspace'],
  },
]

// 形似但不同：同一主题、不同事实 → 不应合并
const distinctCases = [
  {
    name: '不同主题',
    old: '鱼今天中午吃了白米饭，配了一碟咸菜。',
    new: '主人让鱼把插件发布到 dsh 插件市场，等 CI 跑完。',
    kwOld: ['午饭', '白米饭', '咸菜'],
    kwNew: ['插件', '发布', '市场', 'CI'],
  },
]

console.log('== 判据：真重复应命中 ==')
for (const c of dupCases) {
  check(c.name, () => {
    const p = dupPairScore(c.old, c.new, c.kwOld, c.kwNew)
    assert.equal(p.hit, true, `未命中 ${JSON.stringify(p)}`)
  })
}

console.log('== 判据：形似但不同不应命中 ==')
for (const c of distinctCases) {
  check(c.name, () => {
    const p = dupPairScore(c.old, c.new, c.kwOld, c.kwNew)
    assert.equal(p.hit, false, `误合并 ${JSON.stringify(p)}`)
  })
}

console.log('== 合并内容语义 ==')
check('完全一句 → 原样', () => {
  const s = '完全一样的一句话 testing 123'
  assert.equal(dupMergedContent(s, s), s)
})
check('同义改写 → 保留旧句，不追加', () => {
  const oldT = dupCases[1].old
  assert.equal(dupMergedContent(oldT, dupCases[1].new), oldT)
})
check('半冗余半新增 → 也保留旧句（信息已含）', () => {
  const oldT = dupCases[1].old
  const mixed = 'qwen-image 要 2K 必须传 size="2048*2048"，出图按 2K 档 ¥0.50 计费。'
  assert.equal(dupMergedContent(oldT, mixed), oldT)
})
check('真新内容 → 追加且不出现「。；另：」', () => {
  const appended = dupMergedContent('甲。', '乙丙丁戊，完全不同的新句子内容在这里。')
  assert.ok(appended.includes('；另：'))
  assert.ok(!appended.includes('。；另：'), appended)
})
check('超长追加截断到 700 字以内', () => {
  const long = '丙'.repeat(900)
  const out = dupMergedContent('短的旧事实。', long)
  assert.ok(out.length <= 700, `len=${out.length}`)
  assert.ok(out.endsWith('…'))
})

console.log('== 关键词合并 ==')
check('并集去重且大小写不敏感', () => {
  const kw = dupMergeKeywords(['部署', 'DevOps'], ['devops', '回滚', '部署'])
  assert.deepEqual(kw, ['部署', 'DevOps', '回滚'])
})
check('最多 13 个', () => {
  const kw = dupMergeKeywords(Array.from({ length: 20 }, (_, i) => `k${i}`), [])
  assert.equal(kw.length, 13)
})

console.log('== 阈值常量自检 ==')
check('阈值区间合理', () => {
  for (const v of [DEDUP_COS, DEDUP_STRONG_COS, DEDUP_COV_ONLY]) assert.ok(v > 0 && v < 1)
  assert.ok(DEDUP_COS < DEDUP_STRONG_COS)
})

console.log(`\npass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
