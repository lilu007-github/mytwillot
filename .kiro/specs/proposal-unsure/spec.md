# Unsure changes（标出没把握的改动）

> 单页 spec。状态：已实现（2026-12-24）。

## 要解决的问题

一份整理方案常有几百条，用户不可能逐条看。按文件夹汇总之后，整体对不对能看出来，但 Claude 自己拿不准的那几条仍混在里面。

目标：**Claude 提交时标出没把握的改动，审核页把它们单独放在最上面**，用户只需要看这些。

## 不做什么

- 不打分数。模型给的"把握 0.7"不可靠，也没人知道该怎么用，只分"没把握"和"其他"。
- 不在审核页里改目标文件夹。不同意就取消勾选，之后手动移动。
- 完全看不出内容的（只有链接或图片）不算"没把握"：照旧不写进方案，留在 Unsorted。

## 约定 1：方案格式加一个可选字段

`changes[]` 新增 `unsure`：

```json
{ "id": "123", "folder": "AI/其他", "unsure": true, "reason": "也可能放个人成长：讲 AI 时代怎么选方向" }
```

- 只有 `true` 有意义；省略或 `false` 都是"其他"，文件里不写 `false`。
- `unsure: true` 必须带 `reason`，写清在犹豫什么。CLI / MCP 提交时检查，缺了就和其他问题一起报错；插件读文件时不因此拒绝。
- 不升 `AGENT_PROPOSAL_SCHEMA`：旧插件会忽略这个字段，照常显示和应用。

## 约定 2：MCP 和命令行

- `propose_changes` 的 `changes[]` 增加 `unsure`。工具说明写明：只标真正在两个去处之间犹豫的，一般不超过一成；全标等于没标。这是建议，超过也不拒绝。
- `propose_changes` 的返回值和 `xmark propose` 的输出加上没把握的条数。
- `organize` 和 `triage` 预设提示加一句：拿不准的标 `unsure`。

## 审核页

- 有没把握的改动时，最上面多一组 **Check these first (N)**，默认展开，每条显示目标文件夹和理由。没有就不显示。
- 这些改动只出现在这一组，不在下面的文件夹里重复；文件夹的条数也不含它们。
- 已失效或已应用过的，照旧归到 "with nothing to apply"。
- 勾选、应用、整批撤销的规则不变。

## 关键决定

| 决定 | 原因 |
| --- | --- |
| 默认勾选 | 没勾选的会随方案丢弃；而且能整批撤销，放错的代价很小 |
| 必须写理由 | 只标"没把握"却不说犹豫什么，用户还得自己从头判断 |

## 改哪些文件，怎么验证

- `packages/utils/agent-proposals.ts`：字段、解析、提交时的理由检查、带进审核计划。测试：保留 `true`、丢掉其他值、缺理由报错、旧方案照常解析。
- `packages/cli/src/{mcp,proposals,cli}.ts`：参数、说明、条数、预设提示。测试：经 MCP 提交后文件里有标记。
- `x-bookmarks/src/libs/proposal-groups.ts`、`components/AgentProposals.tsx`：单独成组、置顶、展开。测试：不重复计数，取消其中一条后只应用其余的。
- `docs/agent-access.md`、`packages/cli/README.md`：说明新字段。
