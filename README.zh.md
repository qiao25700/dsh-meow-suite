# Meow 记忆套件

两个配着用的 DeepSeek Harness 插件：

| 包 | 干什么 |
| --- | --- |
| [`packages/meow-memory-plus`](packages/meow-memory-plus) | 跨会话记忆引擎：SQLite 七层存储、首轮快照注入、每消息关键词命中、有效期窗口、会过期的记忆、写入三分类、梦境整理。基于 [`meow-memory`](https://github.com/Phant0Meow/dsh-meow-memory) 0.35.0 分支，修了检索与写入路径上的问题。 |
| [`packages/meow-starmap`](packages/meow-starmap) | 那个记忆库的星图视图：层级成星系、项目成星座、最近更新的记忆会发光。只读，数据不出本机。 |

## 安装

```bash
cd packages/meow-memory-plus && npm pack && cd ../..
dsh plugin --profile <profile> add ./packages/meow-memory-plus/meow-memory-plus-0.1.0.tgz
cd packages/meow-starmap && npm pack && cd ../..
dsh plugin --profile <profile> add ./packages/meow-starmap/meow-starmap-0.1.0.tgz
```

上架之后也可以直接按包名从 npm 装。装完重启 DSH。

## 隐私

这个仓库里**只有代码、提示词模板和文档**：

- 没有记忆库、没有会话日志、没有截图、没有任何用户标识；
- `memory.db` 在运行时才出现在各工作区，永不进包——`.gitignore` 与 `scripts/audit.mjs` 一起守着这条线；
- 星图只在本机读库、在本机页面渲染。

每次发布前跑 `node scripts/audit.mjs`：遇到数据库文件、截图、本机绝对路径、像密钥的字符串就直接失败。

## 发布

```bash
node scripts/audit.mjs
cd packages/meow-memory-plus && npm run build && npm test && cd ../..
git commit -am "release"
node scripts/market-index.mjs <owner/repo>   # 生成 market/plugins.json
```

然后推仓库、往市场的精选列表提一条（见 `market/README.md`）。

## 协议

MIT。上游 `meow-memory` 的版权归 Phant0Meow 与贡献者；星图视图同源。