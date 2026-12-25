# Book library（书库接入）

> 单页 spec。状态：第一期已实现（2026-12-24）；第二期未开始。

## 要解决的问题

用户看到推荐的书就收藏、下载，放进本地书库，然后就忘了。书库里已有约 820 个电子书文件，其中不少书后来又被收藏，用户却不记得自己有。

目标：**过收藏时，推文里提到的书如果书库里已经有，直接说"你有，在哪个文件夹"**，不用再找、再下。

## 不做什么

- 不自动下载书，也不接入 Z-Library 等未授权来源。
- 不移动、不改名、不删除书库里的任何文件；不写入书库文件夹。
- 不打开书的内容，只看文件名和路径。书库在 OneDrive 里，大部分文件只在云端（抽查时 853 个里有 718 个），读内容会触发大量下载。
- 不改镜像格式，不改插件：书库只存在于 CLI / MCP 这一侧。
- 第一期不做阅读进度，也不主动推荐该读哪本（见第二期）。

## 第一期

### 约定 1：配置项 `books`

`~/.config/xmark/config.json` 新增可选字段，一个或多个文件夹，支持 `~`：

```json
{ "books": ["~/Library/CloudStorage/OneDrive-Personal/Book"] }
```

- 递归扫描 `pdf`、`epub`、`mobi`、`azw3`；忽略隐藏文件、压缩包和其他格式。不跟随符号链接。
- 文件夹不存在或没有读取权限时跳过，并在结果里说明，不报错退出。
- 每次调用现扫，不建缓存：只列目录，几百到几千个文件足够快。

### 约定 2：从文件名得到书名

每个文件得到 `{ title, author, format, path }`，`path` 相对于书库文件夹；配置了多个文件夹时，前面加上该文件夹的名字。规则按真实文件名归纳：

| 文件名 | 书名 | 作者 |
| --- | --- | --- |
| `High Output Management (Andrew S. Grove) (z-library.sk, …).epub` | High Output Management | Andrew S. Grove |
| `Man's Search for Meaning -- Viktor E_ Frankl -- 1946 -- ….epub` | Man's Search for Meaning | Viktor E. Frankl |
| `Fundamentals of Software Architecture-9781492043447.epub` | Fundamentals of Software Architecture | 无 |
| `Grokking.Algorithms.2nd.Edition.pdf` | Grokking Algorithms 2nd Edition | 无 |
| `978-3-031-94687-5.pdf`、`book.epub` | 原文件名 | 无 |

认不出的不猜，保留原文件名，照样能搜到。

### 约定 3：MCP 工具 `find_books`（只读，`readOnlyHint`）

参数：`queries`，1～30 个字符串，每个是书名，可以带作者。中英文书名不同时，两个都传。

```jsonc
{
  "total": 819,
  "notes": [],                       // 跳过的文件夹等
  "results": [
    {
      "query": "The Art of Doing Science and Engineering",
      "matches": [                   // 最多 5 条，最像的在前；没有则为空数组
        { "title": "…", "author": "Richard W. Hamming", "format": "epub",
          "path": "New/The Art of Doing….epub", "match": "exact" }
      ]
    }
  ]
}
```

- 比较前统一大小写、全半角和标点。
- `exact`：书名相同，或一方是另一方加副标题（从开头起按整词匹配，较短一方至少 3 个词或 4 个汉字，中文只在标点处断开）；短书名后面只跟着作者名也算。
- `possible`：查询的词大部分出现在书名和作者里。需要模型或用户再看一眼，不能直接说"你有"。
- 没配置 `books` 时返回空结果，并提示 `xmark books add <文件夹>`。

### 约定 4：CLI 命令

- `xmark books`：列出书库文件夹、文件总数、各格式数量，以及跳过的文件夹。
- `xmark books add <文件夹>` / `xmark books rm <文件夹>`：只改配置，不动文件夹。
- `xmark books find <书名>`：与 `find_books` 相同，一次查一本，书名不用加引号，支持 `-f text|md|json`。
- `xmark books dupes`：列出疑似重复（书名相同的多个文件）。只列出，不处理；同一本书的 PDF 和 EPUB 会标明是不同格式。

### 约定 5：接入过收藏

MCP prompt `triage` 加一步：配置了书库时，模型从这批收藏里找出点名的书，一次调用 `find_books`，然后：

- 已有（`exact`）：在表格里写"已有：`New/…`"。
- 不确定（`possible`）：写"可能已有"，附文件名。
- 没有：只写"书库里没有"，不催用户去找。

有没有这本书不影响结论：结论仍按目标判断。`triage_queue` 的返回格式不变。

### 关键决定

- **由模型认出推文里的书，CLI 只负责查有没有。** 用现有数据试过让程序拿 798 个书名去匹配全部书签：命中 71 个书名，但排在最前的是 `book`（314 条）、`math`（141）、`leetcode`（37）这类误报；只写在图片里的书名也匹配不到。
- **只看文件名。** 准确度不如读元数据，但不会触发 OneDrive 下载，也不需要解析 PDF / EPUB 的依赖。
- **路径会给模型看到。** 匹配到的文件名和相对路径会进入 Claude 的上下文；没匹配到的不会，也不提供"列出全部书"的 MCP 工具。
- **真实书单不进仓库。** 仓库是公开的，测试只用虚构文件名。

### 要改的文件与测试

- `packages/cli/src/data.ts`：配置类型加 `books`。
- `packages/cli/src/books.ts`（新）：扫描、解析文件名、匹配、查重。`books.test.ts` 用临时文件夹覆盖：上表每种文件名、副标题、中文书名、短书名不误报、文件夹缺失、扫描后文件无变化。
- `packages/cli/src/cli.ts`：`books` 命令；`cli.test.ts`。
- `packages/cli/src/mcp.ts`：`find_books` 工具，`triage` prompt 加一步；`mcp.test.ts` 更新工具清单。
- 文档：`docs/agent-access.md`、`packages/cli/README.md`、`CLAUDE.md`。

验收：在真实书库上查今天收藏里的四本（Hamming、软件架构、The Odyssey、Man's Search for Meaning），都应为 `exact`。

## 第二期（第一期用几天后再定）

- **防吃灰**：对照目标文件，每次最多推荐一本书库里的书，说明为了哪件事、先看哪几章。
- **阅读状态**：想读 / 在读 / 读完。存在哪里（配置旁的文件，还是书库里的子文件夹）届时再定。
- **没有的书**：给出图书馆、Open Library 等正规渠道的查找链接；公版书确认后下载。

## 已定（2026-12-24 用户确认）

1. 扫描整个 `Book`，不只 `Book/New`：老书也算"已经有了"。
2. `Book/Stock` 里的交易书合集算进来。
3. `xmark books dupes` 放在第一期：和查书共用同一套书名解析，成本很低。
