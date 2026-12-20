# meow-starmap

给 [meow-memory](../meow-memory-plus) 记忆库用的星图视图：每条记忆是一颗星，每个层级是一个星系，每个项目是一片星座。

## 能看到什么

- 七个层级（`soul`、`user`、`project`、`fact`、`lesson`、`topic`、`rules`）各成一个星系。
- 层级里的项目结成星座。
- 时间与重要性决定星星的大小和亮度，最近更新过的记忆会脉冲。
- 点星星读内容；顶部一个搜索框检索全库。
- 刷新按钮重新读 SQLite，不用重启 DSH。

## 数据来源

插件直接只读查询工作区里的 `memory.db`，候选顺序：

1. 配置里的 `dbPath`；
2. 环境变量 `MEOW_MEMORY_DB` / `DSH_MEOW_DB`；
3. `<cwd>/.dsh-meow/memory.db`、`~/.dsh-meow/memory.db`、`~/.dsh/**/.dsh-meow/memory.db`；
4. `MEOW_STARMAP_ROOTS` 里追加的扫描根（用系统路径分隔符分隔）。

体积最大的候选胜出——记忆最多的库必然最大。

记忆内容不出本机：页面由你自己的 DSH web 服务器提供，只读你自己的文件。

## 安装

```bash
dsh plugin --profile <profile> add meow-starmap
```

重启 DSH，侧边栏会多出星图入口。

## 已知简化

- `shortcut: 2D 星域`：上游的 3D 角色场景没有带过来，中心是一颗程序生成的发光核心。
- `shortcut: 只读`：不支持在星图里改记忆，改记忆请用记忆工具。
