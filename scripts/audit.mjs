/**
 * 发布前隐私审计：确认仓库里没有个人数据、记忆库、截图或本机路径。
 * 用法：node scripts/audit.mjs [--strict]
 * 退出码 1 = 发现问题（strict 模式下也用于 CI）。
 */
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// pathname 会把中文目录名百分号编码，必须用 fileURLToPath。
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', '.git', 'lib', 'smoke']);
const FORBIDDEN_EXT = /\.(db|db-wal|db-shm|sqlite|sqlite3|png|jpe?g|webp|gif|mp4|log)$/i;
const TOKENS = [
  '大肥鱼',
  'C:\\\\Users\\\\qiao',
  'qiao@',
  'D:\\\\大肥鱼',
  'dafeiyu',
  'sk-',
  'Bearer ',
  'ghp_',
  'MEMORY_DB_SNAPSHOT',
];
// 两个扫描脚本自身持有敏感词表（必然命中自己），跳过；`.dsh-meow/memory.db` 是运行时路径，不是数据。
const SELF = new Set(['scripts/audit.mjs', 'scripts/privacy-deep.mjs']);
const ALLOWED_BINARY = new Set(['core.png']);

const problems = [];
const files = [];

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relative(ROOT, abs).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(abs);
      continue;
    }
    if (rel === 'package-lock.json' || SELF.has(rel)) continue;
    if (FORBIDDEN_EXT.test(entry.name) && !ALLOWED_BINARY.has(entry.name)) {
      problems.push(`禁止随包发布的文件类型: ${rel}`);
      continue;
    }
    files.push(rel);
  }
}

await walk(ROOT);

for (const rel of files) {
  const abs = join(ROOT, rel);
  if (statSync(abs).size > 2_000_000) continue;
  const text = await readFile(abs, 'utf8').catch(() => '');
  for (const token of TOKENS) {
    if (text.includes(token)) problems.push(`命中敏感词 "${token}" 于 ${rel}`);
  }
}

// 未初始化的仓库也要能跑：git 不存在时跳过提交检查。
let head = '';
try {
  head = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim();
} catch {
  head = '(no git)';
}

console.log(`审计 ${files.length} 个文件，git ${head}`);
if (problems.length > 0) {
  for (const p of problems) console.log('✗ ' + p);
  process.exit(1);
}
console.log('✓ 未发现个人数据');
