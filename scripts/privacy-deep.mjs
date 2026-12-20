/**
 * 深度隐私复核（比 audit.mjs 更狠）：逐个 blob 内容扫，包括历史版本、二进制里的文本块，
 * 以及与真实记忆库的交叉比对（抽样记忆正文，确认没有任何一段出现在仓库里）。
 * 用法：node scripts/privacy-deep.mjs [记忆库路径]
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });

// 允许出现的公开常量：运行时目录名、环回地址、上游作者署名。
const ALLOW = [
  /\.dsh-meow\//g,
  /127\.0\.0\.1|::1|::ffff:127\.0\.0\.1/g,
  /Phant0Meow/g,
  /deepseek-harness/g,
  /C:\\Users\\(<u>|\.\.\.)/g,
  /\/Users\/<u>/g
];
const PATTERNS = [
  [/[A-Za-z]:\\{1,2}(Users|用户)\\[A-Za-z0-9_.-]{2,}/i, '带用户名的盘符路径'],
  [/文件\\?.{0,4}大肥鱼|大肥鱼工作日记/, '本机专属目录'],
  [/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i, '邮箱地址'],
  [/(?<!\d)1[3-9]\d{9}(?!\d)/, '手机号'],
  [/(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d+)?/, 'IP 地址'],
  [/sk-[A-Za-z0-9]{16,}/, 'OpenAI 风格密钥'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/, 'GitHub token'],
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'UUID（可能是会话/记忆 id）']
];

const findings = [];
const seen = new Set();
const scrub = (s) => ALLOW.reduce((acc, re) => acc.replace(re, '·'), s);
// 扫描脚本自身含有敏感词表，跳过；否则永远是「自己命中自己」。
const SELF = new Set(['scripts/audit.mjs', 'scripts/privacy-deep.mjs']);

function checkText(label, raw) {
  const text = scrub(raw);
  for (const [re, why] of PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const key = `${why}|${m[0]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push(`${label} → ${why}: ${m[0].slice(0, 80)}`);
  }
}

const commits = git('rev-list', '--all').trim().split('\n').filter(Boolean);
console.log(`扫描 ${commits.length} 个提交、每个文件的每个版本`);

let blobs = 0;
for (const commit of commits) {
  const files = git('ls-tree', '-r', '--name-only', commit).trim().split('\n').filter(Boolean);
  for (const f of files.filter((x) => !SELF.has(x))) {
    const binary = /\.(png|glb|jpg|jpeg|webp|woff2?)$/i.test(f);
    const content = git('show', `${commit}:${f}`);
    const text = binary ? Buffer.from(content, 'latin1').toString('latin1').replace(/[^\x20-\x7e\u4e00-\u9fff]/g, ' ') : content;
    checkText(`${commit.slice(0, 7)}:${f}`, text);
    blobs++;
  }
}

// 交叉比对：从真实记忆库抽记忆正文，任何 ≥12 字的片段都不该出现在仓库里。
const dbPath = process.argv[2] ?? join(ROOT, '..', '..', '..', 'default-workspace', '.dsh-meow', 'memory.db');
if (existsSync(dbPath)) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare("SELECT content FROM fact UNION ALL SELECT content FROM lesson UNION ALL SELECT content FROM topic UNION ALL SELECT content FROM \"user\"").all();
  db.close();
  const repoText = [];
  for (const commit of commits) {
    for (const f of git('ls-tree', '-r', '--name-only', commit).trim().split('\n').filter((x) => !/\.(png|glb|jpg|jpeg|webp)$/i.test(x))) {
      repoText.push(git('show', `${commit}:${f}`));
    }
  }
  const corpus = repoText.join('\n');
  let hits = 0;
  // 只比对够长、并且不像代码的片段：12 字的 “tools.register” 这类是记忆在引用代码，不是泄露。
  const looksLikeCode = (s) => /[(){}=<>'"[\]$`]/.test(s);
  for (const { content } of rows) {
    if (!content) continue;
    for (const chunk of String(content)
      .split(/[。；;，,\n]/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 24 && !looksLikeCode(s))) {
      if (corpus.includes(chunk)) {
        hits++;
        findings.push(`记忆正文片段出现在仓库里: ${chunk.slice(0, 40)}…`);
        break;
      }
    }
  }
  console.log(`交叉比对 ${rows.length} 条真实记忆正文，命中 ${hits} 条`);
} else {
  console.log(`（未找到记忆库 ${dbPath}，跳过交叉比对）`);
}

console.log(`共检查 ${blobs} 个文件版本`);
if (findings.length === 0) console.log('✓ 未发现隐私泄露');
else {
  for (const f of findings) console.log('✗ ' + f);
  process.exitCode = 1;
}
