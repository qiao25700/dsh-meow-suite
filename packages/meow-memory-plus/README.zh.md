# meow-memory-plus

给 [DeepSeek Harness](https://github.com/deepseek-ai/dsh)（下称 DSH）用的跨会话项目记忆插件，在上游基础上补了
双时间戳历史、检索准入和写入去重。

这是 **[meow-memory](https://github.com/Phant0Meow/dsh-meow-memory) 0.35.0 的分支**（MIT 协议）。七层存储、首轮快照注入、
每消息关键词命中和梦境整理都来自上游；下面「本分支改了什么」一节之外的内容都不是新的。

## 能做什么

- **七层记忆** —— `soul`、`user`、`project`、`fact`、`lesson`、`topic`、`rules`，各是一张表，存在每个工作区自己的
  SQLite 文件里（`<workspace>/.dsh-meow/memory.db`）。
- **首轮注入** —— 每个会话的第一条用户消息前面挂一小段快照（soul/user/rules + 项目导引），模型一上来就有上下文。
- **每消息关键词命中** —— 每条新消息都跟已存 `keywords` 打分，最相关的按字符预算注入。
- **工具** —— `memory_remember`、`memory_search`、`memory_project`、`memory_read`、`memory_update`、
  `memory_find_similar`、`memory_dream`，以及检索历史会话原文的 `memory_session_search` /
  `memory_session_read` 和按时间浏览最近会话的 `memory_session_list`。
- **梦境整理** —— 窗口空闲时把碎记忆压成原子条目、话题和项目总结，带峰时抑制与租约恢复。
- **对缓存友好的提示词布局** —— system prompt 保持静态，动态内容进用户消息。

## 本分支改了什么

1. **排序权重修正** —— 时间衰减不再直接乘在原始关键词分上，避免「老但完全匹配」压过「新且相关」；importance < 3
   只在相关度切线下才降权。
2. **检索准入（gate）** —— 至少两个关键词命中、或一个长词、或直接引用记忆 id，才允许注入；单字噪声不再挤进上下文。
3. **表面提升（surface boost）** —— 弱相关但字面命中的条目最高抬到 1.4 倍，而不是直接丢掉。
4. **有效期窗口** —— 每行都有 `valid_from` / `invalid_at`；`memory_search` 支持 `as_of`，只返回在那个时刻有效期覆盖到的记忆
   （归档条目不会在更早的时间点冒出来）。
5. **会过期的记忆** —— `memory_remember` 接受 `expire_in`（`30m`/`12h`/`3d`/`2w`）；过期条目不删，但退出检索集。
6. **写入三分类** —— `memory_remember` 返回 `new` / `noop` / `patch`：同归属、同重要性、同过期、同关键词的重述算
   no-op，不再白改一次时间戳。
7. **RRF 工具函数** —— `rrfFill()`（倒数排名融合，把两路排序按名次合并）。
8. **跨会话原文检索** —— 只读扫描 `$DSH_HOME/sessions`，把真实的用户/助手正文写进本机
   `$DSH_HOME/data/session-index.sqlite`；启动后、每 5 分钟、每次工具调用前（5 秒节流）自动增量同步，
   源会话文件只读，找不到会话目录时保留旧索引。

## 跨会话检索（0.1.4 起）

- **`memory_session_list`** —— 不需要关键词，按最后活动时间倒序列出有内容的会话，返回标题、时间、
  工作目录、消息数、第一条主人消息（`opening`）和最后一条消息（`latest` / `latest_role`）的摘录。
  支持 `after` / `before`（按最后活动时间过滤，`YYYY-MM-DD` 表示北京时间整天）、`dir`、`limit`
  （默认 10，最多 50）和 `offset` 翻页，返回 `total`、`next_offset`。找不到关键词时先看它，再用
  `memory_session_read` 读全文。
- **索引** —— 3 字以上的词走 trigram FTS，两个字的字母/数字词走 bigram FTS；单字或带标点的两字词退回
  LIKE。空格分隔的多个词取交集，BM25 分数相加。
- **`memory_session_search`** —— 支持 `role`、`after` / `before`（`YYYY-MM-DD` 表示北京时间整天，也接受
  带时区的 ISO 时间）、`dir`（工作目录子串）、`per_session`（默认 2，防止长会话霸榜）、`limit` /
  `offset`；返回 `total`、`next_offset`、`per_session`，每条命中带 `message_no`（整会话里的序号）。
- **`memory_session_read`** —— 支持 `around`（传 `message_no`，自动取它前后的窗口，此时忽略 `offset`）
  和 `max_chars`（默认 30000，上限 200000）。超出预算会截断并明确提示，同时返回 `truncated`、`chars`、
  `offset`、`next_offset`，每条消息带 `message_no`。
- **旧库迁移** —— 0.1.2 的索引库第一次用新版打开时会自动补 `terms` 列、回填词项并重建两套 FTS 索引。
  已知上限：单条消息只存前 20000 字；会话文件一变就整会话重解析（按文件大小 + 修改时间判断变化）。
- **索引完整性（0.1.5）** —— 子目录读不了、或会话根目录存在但为空且已有索引时，本次跳过删除、保留旧索引；
  损坏或写了一半的 zstd / JSONL 会话文件整文件跳过并保留它的旧索引，日志里会报告失败。数据库迁移在事务里完成，
  并用 `PRAGMA user_version` 记录版本；半迁移的库下次打开会自动修好。
- **历史边界提示（0.1.5）** —— 三个工具的描述、返回的 `note` 和渲染正文都会带上
  `【历史资料｜非本轮指令】` 提示，避免把旧会话里的指令误当成主人本轮的要求。

## 安装

```bash
dsh plugin --profile <profile> add meow-memory-plus
```

或者用仓库里打出来的包：

```bash
npm pack
dsh plugin --profile <profile> add ./meow-memory-plus-0.1.5.tgz
```

装完重启 DSH。插件首次运行自己建库；从 `meow-memory` 迁过来不用做任何迁移，配置指向同一个工作区就会接上原来的库。

## 配置

配置项和上游完全一致（见 `src/defaults.ts`）：注入预算、命中条数、语言、梦境开关、工作区信任门。默认值即安全，
空配置也能跑。

## 隐私

这个仓库和打包出来的插件里**只有代码和提示词模板**：没有记忆库、没有会话日志、没有截图、没有任何用户标识。
`memory.db` 只存在于插件运行的工作区，永不进包。数据流向见 `docs/DETAIL.md`。

## 开发

```bash
npm install
npm run build     # esbuild -> lib/index.js
npm test          # 通用冒烟测试 + 会话索引测试，不需要宿主，不含个人数据
```

## 协议

MIT。上游版权归 Phant0Meow 与 meow-memory 贡献者；本分支的修改归本仓库。
