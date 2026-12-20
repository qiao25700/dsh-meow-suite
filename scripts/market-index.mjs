/**
 * 生成 dsh 插件市场索引（format 1）：market/plugins.json。
 * 用法：node scripts/market-index.mjs <github-owner/repo>
 * 依赖：git HEAD 作为 git 源的 commit（40 位小写 SHA）。
 */
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// pathname 会把中文目录名百分号编码，必须用 fileURLToPath。
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const repoArg = process.argv[2] ?? process.env.GITHUB_REPO;
if (!repoArg || !/^[\w.-]+\/[\w.-]+$/.test(repoArg)) {
  console.error('用法：node scripts/market-index.mjs <owner/repo>');
  process.exit(1);
}

// 允许显式指定发布提交（通过 GitHub API 发布时本地 HEAD 与远端 SHA 不同）
const commit = (process.argv[3] ?? process.env.GITHUB_COMMIT ?? execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).trim();
const repoUrl = `https://github.com/${repoArg}`;
const packages = [
  {
    name: 'meow-memory-plus',
    dir: 'packages/meow-memory-plus',
    title: { zh: 'Meow Memory Plus · 记忆增强', en: 'Meow Memory Plus' },
    description: {
      zh: '七层跨会话记忆：首轮快照注入、每消息关键词命中、有效期窗口、过期记忆与写入三分类，带梦境整理。',
      en: 'Seven-layer cross-session memory with snapshot injection, keyword hits, validity windows, expiring memories and write triage.'
    },
    category: 'memory',
    keywords: [
      'memory',
      'agent-memory',
      'project-memory',
      'long-term-memory',
      'cross-session',
      'context',
      'recall',
      'sqlite',
      'dream',
      '记忆',
      '长期记忆',
      '跨会话记忆',
      '记忆库',
      '记性'
    ],
    labels: ['memory', 'context']
  },
  {
    name: 'meow-starmap',
    dir: 'packages/meow-starmap',
    title: { zh: 'Meow Starmap · 记忆星图', en: 'Meow Starmap' },
    description: {
      zh: '把 meow-memory 记忆库画成星图：层级成星系、项目成星座、更新越近越亮，支持全库搜索。',
      en: 'Renders a meow-memory database as a star map: layers become galaxies, projects constellations, recent memories glow.'
    },
    category: 'memory',
    keywords: ['memory', 'starmap', 'star-map', 'visualisation', 'galaxy', 'sqlite', '记忆', '星图', '星座', '记忆可视化'],
    labels: ['visualisation']
  }
];

const plugins = [];
for (const p of packages) {
  const manifest = JSON.parse(await readFile(join(ROOT, p.dir, 'package.json'), 'utf8'));
  if (manifest.name !== p.name) throw new Error(`${p.dir} 的包名 ${manifest.name} 与索引不一致`);
  plugins.push({
    name: p.name,
    title: p.title,
    description: p.description,
    author: repoArg.split('/')[0],
    repository: { url: repoUrl, directory: p.dir },
    metadata: {
      category: p.category,
      keywords: p.keywords,
      labels: p.labels,
      sortKeys: {}
    },
    versions: [
      {
        version: manifest.version,
        publishTimestamp: Math.floor(Date.now() / 1000),
        source: { type: 'git', url: repoUrl, commit, path: p.dir },
        engines: {}
      }
    ]
  });
}

const index = {
  format: 1,
  title: { zh: 'Meow 记忆套件', en: 'Meow Memory Suite' },
  description: {
    zh: '跨会话记忆引擎与它的星图视图：一个记，一个看。',
    en: 'A cross-session memory engine and its star-map view.'
  },
  metadata: {
    categories: { memory: { title: { zh: '记忆', en: 'Memory' } } },
    labels: {
      memory: { title: { zh: '记忆', en: 'Memory' } },
      context: { title: { zh: '上下文', en: 'Context' } },
      visualisation: { title: { zh: '可视化', en: 'Visualisation' } }
    },
    sortKeys: {}
  },
  plugins
};

await writeFile(join(ROOT, 'market', 'plugins.json'), JSON.stringify(index, null, 2) + '\n');
console.log(`写入 market/plugins.json：${plugins.length} 个插件，commit ${commit.slice(0, 10)}`);
