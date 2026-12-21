import { cpSync, existsSync, rmSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import * as esbuild from 'esbuild';

// esbuild resolves @deepseek-ai/* peers from the profile that installs this package; when the
// package is built outside a profile (CI, dev box), point DSH_MEOW_NODE_PATHS at extra
// node_modules directories, separated by the platform path delimiter.
const extraPaths = (process.env.DSH_MEOW_NODE_PATHS ?? '')
  .split(delimiter)
  .filter((p) => p.length > 0 && existsSync(p));

await esbuild.build({
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  external: ['@deepseek-ai/schemastery', '@deepseek-ai/dsh-llm'],
  ...(extraPaths.length > 0 ? { nodePaths: extraPaths } : {}),
  legalComments: 'none'
});

// 同义合并的纯函数单独出一份小包，测试直接 import 它，不用去 bundle 里抽字符串。
await esbuild.build({
  entryPoints: ['src/dedup.ts'],
  outfile: 'lib/dedup.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  legalComments: 'none'
});

// prompt-loader.ts reads <package>/lib/prompts at runtime, so the markdown ships as data, not code.
rmSync('lib/prompts', { recursive: true, force: true });
cpSync('src/prompts', 'lib/prompts', { recursive: true });

console.log(`built ${resolve('lib/index.js')} + ${resolve('lib/dedup.js')} and copied src/prompts -> lib/prompts`);
