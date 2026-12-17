# Bookmark triage（过收藏）

> 单页 spec。状态：草案，2026-12-16。先评审这一页，再写代码。

## 要解决的问题

用户每天收藏很多，大部分是"怕错过"顺手点的，和手头目标无关；同一份资料（同一门课、同一篇长文）还会被反复收藏 5～8 次。收藏越多，注意力越散。

目标：**每天花几分钟，对照自己的目标把新收藏过一遍**——少数"马上用"，一些"参考"，其余"放过"；过的结果写回 XMark，以后不再打扰。长期再让系统从这些判断里学会自动预判（第二期）。

## 不做什么

- 不在插件里加 AI 按钮，也不让插件调用订阅（见 agent-access：订阅只走 Claude Code / MCP）。
- 不删除 X 上的收藏、不改 X 上任何东西。
- 不新开写入通道：写回只走现有的 `propose_changes` → 用户在 Export → Proposals 勾选应用。
- XMark 不解析目标文件的内容，不内置任何"求职""学习"等领域逻辑；目标文件对它只是给模型看的文本。
- 第一期不做自动预判、不记录判断理由（第二期）。

## 第一期

### 前置修复：链接展开

镜像里最近被动抓到的收藏，正文链接仍是 `t.co` 短链，重复识别和人读都依赖真实网址。原因（2026-12-17 用真实响应确认）：新接口的 `legacy.entities.urls` 是占位，只有 `expanded_url`，没有 `url` 和 `indices`；转换器只补缺失字段，于是保留了占位，展开时找不到短链。已修：`graphql-normalize.ts` 把缺 `indices` 的实体列表当占位，用 `url_entities` 等完整列表替换。图片附带的 `t.co`（`media_entities2`）与老接口一致，不展开。已有的数据要重新同步才会更新。

### 约定 1：配置项 `goals`

`~/.config/xmark/config.json` 新增可选字段：

```json
{ "data": "/Users/x/xmark-mirror", "goals": ["~/Developer/git/career/gaps.md", "~/Developer/git/career/plan.md"] }
```

- 一个或多个 markdown / 文本文件路径，支持 `~`；按顺序拼接。
- 设置方式：`xmark goals add <file>` / `xmark goals rm <file>` / `xmark goals`（列出并显示内容摘要）。也可手改 JSON。
- 文件不存在时跳过并在结果里提示，不报错退出。
- 单个文件读取上限 64 KB，超出截断并提示（防止误配一个大文件塞满上下文）。

### 约定 2：分诊标签

过的结果用三个普通标签表示，名字可在配置里改，默认：

| 结论 | 默认标签 | 含义 |
| --- | --- | --- |
| act | `马上用` | 和当前目标直接相关，这几天就要用；每天建议不超过 3 条 |
| ref | `参考` | 有用但不急，需要时能搜到 |
| skip | `放过` | 和目标无关，或只是怕错过 |

```json
{ "triage_tags": { "act": "马上用", "ref": "参考", "skip": "放过" } }
```

带任一分诊标签的收藏即"已过"，不再进入队列。用标签而不是新字段：插件里已有的标签筛选、批量操作直接可用，镜像格式不用改。

### 约定 3：MCP 工具 `triage_queue`（只读，`readOnlyHint`）

参数：

- `since`：默认 `7d`，同现有筛选语法
- `category`：默认 `bookmarks`（可选 `likes`、`all`）
- `limit`：默认 30 组

返回：

```jsonc
{
  "goals": [{ "file": "~/…/gaps.md", "text": "…" }],   // 拼好的目标文本，含缺失/截断提示
  "triage_tags": { "act": "马上用", "ref": "参考", "skip": "放过" },
  "pending": 41,                                        // 符合条件、还没过的总数
  "groups": [
    {
      "key": "url:academy.claude.com/courses/…",        // 分组依据
      "items": [ /* AgentTweet，组内最新的在前 */ ],
      "saved_count": 5,                                 // 这份资料一共被收藏/点赞了几次（含已过的）
      "already": { "tag": "参考", "ids": ["…"] }       // 同组里已经过过的结论，没有则 null
    }
  ]
}
```

分组规则（任一相同即同组）：引用的同一条推（`quoted.id`）、正文里同一个外部链接（去掉协议、`www.`、追踪参数）、同一个 X 长文（`x.com/i/article/<id>`）。只有 `t.co` 链接、没有其他线索的推各自成组。

`saved_count` 按全部历史统计，用来提示"这个你已经收了 5 次"。`already` 让模型对重复收藏直接沿用上次的结论，不用重新判断。

对应 CLI：`xmark triage [--since 7d] [--category …] [--limit 30] [-f text|md|json]`，输出同一份数据。

### 约定 4：MCP prompt `triage`

在 Claude Code 里输入 `/xmark:triage`（参数同上）。prompt 让模型：

1. 调 `triage_queue`。没有配置目标时，先请用户说出当前 2～5 个目标，并提示用 `xmark goals add` 存下来。
2. 逐组给出结论（act / ref / skip）和一句理由，理由必须引用目标里的具体条目；`act` 每天不超过 3 条，超出降为 `ref`。重复收藏点名"第 N 次收藏"。
3. 用表格列出，等用户改判。
4. 用户确认后调 `propose_changes`，给每条加对应标签（同组每一条都加），`reason` 写结论理由，标题如"过收藏 2026-12-16（23 条）"。
5. 提醒用户去 Export → Agent access → Proposals 应用。

### 关键决定

- **目标放在文件里、由用户维护**，而不是存进 XMark：用户的目标在别处已经在维护（如 career 项目），XMark 只引用，避免两份。
- **结论只有三档**：更细的分类交给文件夹（现有 `organize` 流程）；分诊只回答"现在要不要花注意力"。
- **分组在 CLI 里做，不交给模型**：确定性、可测试，也省上下文。
- **"已过"用标签判断，不另存状态**：唯一事实来源仍是插件里的数据；用户在插件里手动打或删标签，队列自然跟着变。

### 要改的文件与测试

- `packages/cli/src/data.ts`：读写 `goals`、`triage_tags` 配置。
- `packages/cli/src/triage.ts`（新）：队列、分组、`saved_count`、`already`；`triage.test.ts` 用 `fixture.test-helper.ts` 造镜像。
- `packages/cli/src/mcp.ts`：`triage_queue` 工具、`triage` prompt；`mcp.test.ts` 更新工具清单。
- `packages/cli/src/cli.ts`：`triage`、`goals` 命令；`cli.test.ts`。
- 文档：`docs/agent-access.md`、`packages/cli/README.md` 的工具表和命令表，`AGENT_README` 不变（镜像格式没改）。

## 第二期（第一期用几天后再定）

- **记录判断**：用户改判或确认时，把 `{id, verdict, reason, goal_ref, at}` 追加到 `accounts/<owner_id>/triage.jsonl`（CLI 自己的文件，同 proposals，不动用户数据）。
- **自动预判**：新收藏先按"目标 + 过往判断"预打结论，用户只看 `act` 和抽查 `skip`。
- **周报**：`xmark report` 加一节——本周收藏数、各结论占比、重复收藏数、`act` 的完成情况。

## 待定

- 默认标签用中文还是英文（当前按用户习惯定为中文，可配置）。
- `likes` 是否默认也进队列（当前默认只看 bookmarks）。
