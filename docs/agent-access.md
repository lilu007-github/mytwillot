# 让 AI agent 使用你的收藏数据

扩展的数据存在 Chrome 的 IndexedDB 里，浏览器之外的程序读不到。Agent 访问功能分三层：

1. **扩展**把数据镜像成普通文件，写到你选的本地文件夹。
2. **`xmark` 命令行**读取这个文件夹，可以搜索、统计、分析趋势。
3. **MCP 服务**让 Claude Code / Claude Desktop 直接调用这些能力，用中文提问即可。

全部在本机完成，数据不会离开你的电脑（只有你主动让 Claude 总结时，相关内容才会发给 Claude）。Agent 不能直接改你的数据：它提出的整理方案要你在扩展里逐条确认后才会生效。

## 第一步：在扩展里设置镜像文件夹（只做一次）

1. 构建并重新加载扩展：

   ```bash
   cd x-bookmarks && pnpm build
   ```

   打开 `chrome://extensions`，在 XMark 扩展上点"重新加载"。

2. 打开扩展的设置页，进入 **Export**，滚到 **Agent access (CLI / MCP)**。
3. 点 **Choose mirror folder**，选一个文件夹（比如新建 `~/xmark-mirror`）。Chrome 询问写入权限时选"允许"；如果有"每次访问都允许"，选它，以后才能自动刷新。
4. 选好后会立即写入一次，页面显示 "Last mirrored … N items" 就说明成功了。

之后只要扩展设置页开着，镜像会在页面打开时和每 15 分钟自动刷新一次。点 **Mirror now** 可以立刻刷新。

## 第二步：安装命令行工具（只做一次）

在仓库根目录执行：

```bash
pnpm install && pnpm --filter xmark-cli build
node packages/cli/dist/xmark.mjs init ~/xmark-mirror
```

`init` 输出 "Found 1 mirrored account" 就对了。想直接敲 `xmark` 而不写完整路径，可以再执行：

```bash
cd packages/cli && pnpm link --global
```

### 常用命令

```bash
xmark search "AI agent" --since 30d       # 搜最近 30 天
xmark search '"向量数据库" -广告 from:simonw' # 短语、排除词、指定作者
xmark search --folder AI -f md            # AI 文件夹（含子文件夹）全文，Markdown 格式
xmark search --unsorted --category bookmarks  # 还没分类的书签
xmark show 1811044379643293932            # 看某条推文的完整内容和整个对话串
xmark trends --period month --since 6m    # 近半年每月关注的话题和上升词
xmark stats                               # 总量、常收藏的作者、文件夹分布
xmark folders                             # 文件夹及条数
xmark sql "select author, count(*) n from tweets group by 1 order by 2 desc limit 10"
xmark sql --schema                        # 能查哪些表和字段
```

**通用筛选参数**

| 参数 | 说明 |
| --- | --- |
| `--category` | `all` / `bookmarks` / `likes` / `posts` / `replies` / `media` |
| `--folder` | 按文件夹筛选，包含子文件夹 |
| `--unsorted` | 只看没分文件夹的 |
| `--tag`、`--untagged` | 按标签筛选、只看没打标签的 |
| `--author` | 按作者筛选 |
| `--since`、`--until` | `7d`、`2w`、`3m`、`1y`，或 `2026-01-01`、`2026-01` |
| `--has` | 内容类型：`media` / `link` / `thread` / `quote` |

**输出格式**：`--format text|md|json`，`--json` 是 `--format json` 的简写。

**多账号**：用 `--account <用户名>` 切换账号，默认是最近一次镜像的账号。

完整用法见 `xmark --help`。

### 全文索引和 SQL

第一次搜索时，CLI 会从镜像自动生成一个本地 SQLite 索引，放在 `~/.cache/xmark/`；镜像有更新时会自动重建。它带来两样东西：

- **更准的搜索**：按词匹配，并用 bm25 算法排序相关度；中文会先分词再建索引。"rust" 也能匹配到 "rustacean"。索引没命中、但原文里包含查询字符串的结果也不会漏，会排在后面。
- **SQL 查询**：`xmark sql` 可以对数据跑任意只读 SQL，适合预设命令覆盖不到的分析。写操作会被拒绝。

全文检索要配合 `fts_query()`，它会按和索引相同的方式给中英文分词：

```sql
SELECT t.author, t.text FROM tweets_fts
JOIN tweets t ON t.rowid = tweets_fts.rowid
WHERE tweets_fts MATCH fts_query('agent 记忆')
ORDER BY bm25(tweets_fts) LIMIT 20
```

`xmark index` 查看索引位置和条数，`xmark index --rebuild` 强制重建。需要 Node 22.13 或更新版本（用的是 Node 内置的 SQLite）；版本太旧时搜索会自动退回逐条扫描，`sql` 命令会提示升级。

### 整理方案：agent 提建议，你来确认

Agent 不会直接改你的书签。它把"移到哪个文件夹、加减哪些标签"写成一份**整理方案**，放进镜像文件夹的 `accounts/<用户ID>/proposals/`。你在扩展里审阅后才会生效：

1. 让 Claude 整理，比如用预设提示 `organize`，或者直接说"把没分类的书签整理一下"。它会先给你看一张表，然后调用 `propose_changes` 提交方案。
2. 打开扩展设置页的 **Export**，在 **Agent proposals** 里点 **Review**。改动按目标文件夹（或标签）汇总，每组显示条数；如果有书签是从别的文件夹挪过来的，会单独标出来。点开一组能看到每条推文和理由。Claude 拿不准的会单独放在最上面的 **Check these first**，写明在犹豫什么，其余的扫一眼条数就行。
3. 可以取消勾选整组，也可以点开取消某一条，然后点 **Apply N selected**。需要的新文件夹和标签会自动创建，然后镜像会立即刷新。没勾选的改动随方案一起丢弃；不想要整份方案就点 **Dismiss**。
4. 应用后觉得不对，点 **Undo last apply** 整批还原。你之后又手动改过的会保留，不会被覆盖。只能撤销最近一次应用，刷新或关闭页面后就不能撤销了。

命令行也能提交方案：

```bash
xmark propose plan.json     # 或者用 - 从标准输入读
xmark proposals             # 还没处理的方案
```

`plan.json` 的格式：

```json
{
  "title": "整理 AI 相关书签",
  "changes": [
    { "id": "1811044379643293932", "folder": "AI/Agents", "add_tags": ["mcp"], "reason": "讲 MCP 服务器" }
  ]
}
```

`folder` 可以写已有的文件夹名，也可以写 `父/子` 路径，不存在的文件夹会在应用时创建。文件夹名在同一个账号里不能重复：已有 `AI/学习资源` 时再写 `工程/学习资源` 会被拒绝，请沿用已有路径或换个名字。文件夹只对书签有效，标签对所有内容都有效。推文 ID 不在镜像里的方案会被直接拒绝。拿不准的改动可以加 `"unsure": true`，这时必须写 `reason`，说明在犹豫什么。

### 每天过收藏：对照目标，只留真正要用的

收藏多了反而分散注意力。过收藏就是每天花几分钟，拿自己的目标判断新收藏值不值得花时间：

1. 先告诉 XMark 你的目标写在哪：`xmark goals add ~/notes/goals.md`。可以加多个文件，比如求职项目里的差距清单和本周计划。目标在你自己的文件里维护，XMark 只读、不解析。
2. 在 Claude Code 里用预设提示 `triage`（或者说"过一下今天的收藏"）。它会取出还没过的书签，按收藏先后从新到旧排，同一份资料收了好几次的合成一组，并标出"一共收了几次"；以前判过的资料直接沿用上次的结论。
3. 每组给出结论和理由（理由必须对应某个目标）：**马上用**（每次最多 3 条）、**参考**、**放过**。你改判、确认后，它用 `propose_changes` 提交方案，你在扩展里应用，书签就打上对应标签。打了这三个标签之一的就算过过了，不再出现。

```bash
xmark goals                 # 看目标文件
xmark triage                # 看还没过的书签（--category likes 看点赞）
```

标签名可以在 `~/.config/xmark/config.json` 的 `triage_tags` 里改。"收藏先后"来自镜像里的 `sort_index`，更新插件后重新镜像一次才有；之前的镜像按发布时间排。

### 推荐的书，先查自己有没有

告诉 XMark 你的电子书放在哪：

```bash
xmark books add ~/Books                      # 可以加多个文件夹，子文件夹也会扫
xmark books find "High Output Management"    # 这本我有没有
xmark books dupes                            # 疑似重复的文件，只列出不处理
```

之后过收藏时，推文里点名的书会标出"已有"（附位置）、"可能已有"或"书库里没有"。只看文件名，不打开文件，所以放在 OneDrive / iCloud 里也不会触发下载；书库里的文件不会被改动。查到的文件名和路径会给 Claude 看到，没查到的不会。

### 每周阅读周报

`xmark report` 不调用 AI，直接列出这段时间（默认最近 7 天）收藏和点赞的内容，以及高频词、作者、文件夹和"上升词"。上升词是跟之前同样长度的几个时期比较出来的。

`xmark digest` 把这份报告交给本机的 `claude -p`，写成一份中文周报，包括本期主题、新动向和值得深读的内容，附原帖链接：

```bash
xmark report                                   # 纯报告，不用 AI
xmark digest                                   # AI 周报，直接输出
xmark digest --out ~/Obsidian/XMark周报      # 存成 xmark-digest-日期.md
xmark digest --since 1m --model sonnet         # 最近一个月，指定模型
```

调用 Claude 时不开放任何工具，也不加载 MCP 服务，它只能看到这份报告。没装 `claude` 或调用失败时，会退回写纯报告。

**每周自动生成**（macOS）：

```bash
xmark digest --schedule --out ~/Obsidian/XMark周报           # 每周一 9:00
xmark digest --schedule --out ~/Obsidian/XMark周报 --weekday 5 --hour 18  # 每周五 18:00
xmark digest --unschedule                                      # 取消
```

`--schedule` 会注册一个 launchd 任务（`~/Library/LaunchAgents/com.xmark.digest.plist`），日志写在 `~/Library/Logs/xmark-digest.log`。电脑在设定时间处于睡眠状态的话，会在唤醒后补跑；关机则跳过这一次。其他系统上，这个命令会打印一行 crontab，自己加进去即可。

注意：
- 周报基于镜像。想让它包含最新收藏，生成之前扩展设置页要开过，镜像才是新的。
- 时间按推文的发布时间算，不是你收藏的时间。收藏一条很早以前的推文，它不会出现在本周的周报里。

> **旧名 twillot**：命令行和 MCP 已改名为 `xmark`。旧的 `init` 配置和 `$TWILLOT_DATA` 仍然有效；以前注册过 `twillot` MCP 的，先 `claude mcp remove twillot` 再按下面添加。

## 第三步：接入 Claude（只做一次）

### Claude Code

```bash
claude mcp add --scope user xmark -- node /绝对路径/mytwillot-1/packages/cli/dist/xmark.mjs mcp
```

`--scope user` 表示在任何目录下启动 Claude Code 都能用。加完后重启 Claude Code，输入 `/mcp`，看到 xmark 显示已连接就成功了。

### Claude Desktop

编辑 `~/Library/Application Support/Claude/claude_desktop_config.json`，加入下面这段，然后重启 Claude Desktop：

```json
{
  "mcpServers": {
    "xmark": {
      "command": "node",
      "args": ["/绝对路径/mytwillot-1/packages/cli/dist/xmark.mjs", "mcp"]
    }
  }
}
```

## 怎么问

接好之后直接用中文问，Claude 会自己调用工具读你的数据：

- **查资料**："我收藏过哪些讲 RAG 的帖子？挑最有价值的 5 条，说说各自的观点"
- **自由分析**："每个月我收藏最多的 3 个作者是谁？"（Claude 会自己写 SQL）
- **总结**："把我这周收藏的内容按主题总结一下，附上原帖链接"（也可以用预设提示 `digest`）
- **整理分类**："看看我没分类的书签，建议放进哪些文件夹、打什么标签"（也可以用预设提示 `organize`）。Claude 会提交整理方案，你在扩展里确认后生效
- **过收藏**："对照我的目标过一下今天的收藏"（也可以用预设提示 `triage`）。结论以标签形式提交，你确认后生效
- **看趋势**："对比我近半年每个月关注的话题，哪些在升温？"

### MCP 工具一览

| 工具 | 作用 |
| --- | --- |
| `mirror_info` | 有哪些账号、上次镜像时间、条数、待处理的整理方案，用来判断数据新不新 |
| `search_tweets` | 搜索，查询语法和筛选参数同 `xmark search` |
| `get_tweets` | 按 ID 或链接取完整内容（对话串、引用推文、媒体、互动数据） |
| `list_folders`、`list_tags` | 文件夹、标签及条数 |
| `stats` | 按类型、月份统计，常收藏的作者、文件夹、标签 |
| `trends` | 每个时期的高频词（中英文）、话题标签、作者，以及"上升词" |
| `query_sql` | 只读 SQL，用于预设工具覆盖不到的分析；表结构写在工具说明里，agent 能直接看到 |
| `find_books` | 查这些书名在不在你的本地书库里（只看文件名） |
| `triage_queue` | 还没过的收藏（按收藏先后，重复的合成一组），附上你的目标文件和结论标签名，供过收藏用 |
| `propose_changes` | 提交整理方案（移动文件夹、加减标签），要你在扩展里确认后才生效。这是唯一会写文件的工具，只写方案文件，不改数据 |

"上升词"指最近一个时期里出现次数达到以往平均 2 倍以上的词，至少出现 3 次。

## 注意事项

- **数据新鲜度**：Claude 看到的是最近一次镜像的数据。想让它看到最新收藏，先打开扩展设置页或点 Mirror now。`mirror_info` 会告诉它上次镜像的时间。
- **不会直接改数据**：整理方案要你在扩展的 Agent proposals 里勾选应用。
- **自动刷新停了**：Chrome 可能在重启后收回文件夹权限，页面会提示 "Reconnect needed"，点一次 Mirror now 重新授权即可。

## 直接读文件

镜像是普通文件，不用 CLI 也能读：

```
~/xmark-mirror/
├── README.md                     字段说明
├── index.json                    已镜像的账号列表
└── accounts/<用户ID>/
    ├── tweets.jsonl              每行一条推文（JSON），按时间倒序
    ├── folders.json              文件夹（含完整路径和条数）
    ├── tags.json                 标签
    ├── meta.json                 镜像时间、各类型条数
    └── proposals/                agent 提交、等你审阅的整理方案
```

例如用 `jq` 或 DuckDB：

```bash
jq -r 'select(.folder=="AI") | .url' ~/xmark-mirror/accounts/*/tweets.jsonl
duckdb -c "select author.screen_name, count(*) from '$HOME/xmark-mirror/accounts/*/tweets.jsonl' group by 1 order by 2 desc limit 10"
```

数据格式定义在 `packages/utils/agent-mirror.ts`（`AGENT_MIRROR_SCHEMA`）。
