# Implementation Plan: Agent Access (CLI / MCP)

## Tasks

- [x] 1. Shared mirror format
  - [x] 1.1 `packages/utils/agent-mirror.ts`: AgentTweet / folder / tag / meta /
    index types, `toAgentTweet`, `folderPathMap`, `buildAccountSnapshot`,
    `mergeAgentIndex`, mirror README — _Req 1.2, 1.5_
  - [x] 1.2 Unit tests (`agent-mirror.test.ts`)

- [x] 2. Extension writer
  - [x] 2.1 `x-bookmarks/src/libs/agent-mirror.ts`: pick/forget folder,
    `mirrorNow` (single-flight, hash skip, index merge), `autoMirror`,
    `startAutoMirror` — _Req 1.1, 1.3, 1.4, 1.6_
  - [x] 2.2 Export page section `components/AgentMirror.tsx`; start auto
    refresh from `Layout.tsx` after local data loads — _Req 1.1, 1.3, 1.6_
  - [x] 2.3 Tests with an in-memory directory handle (`agent-mirror.test.ts`)

- [x] 3. CLI package `packages/cli`
  - [x] 3.1 Loader + config (`data.ts`) — _Req 2.1_
  - [x] 3.2 Query language, filters, dedupe, sort, paging (`query.ts`) — _Req 2.2, 2.4_
  - [x] 3.3 Stats and trends (`trends.ts`) — _Req 2.3_
  - [x] 3.4 Commands and output formats (`cli.ts`, `format.ts`) — _Req 2.3, 2.5_
  - [x] 3.5 esbuild bundle → `dist/twillot.mjs`

- [x] 4. MCP server (`mcp.ts`) — tools, prompts, reload on change — _Req 3.1–3.4_

- [x] 5. Tests (query, trends, CLI, MCP via in-memory transport), CI steps,
  root format/typecheck, README

- [x] 6. SQLite index — _Req 4_
  - [x] 6.1 `packages/cli/src/sqlite.ts`: build/rebuild by mirror signature
    (atomic rename), tables + FTS5 with Intl.Segmenter pre-segmentation,
    `fts_query()` SQL function, read-only `sql()` with row cap
  - [x] 6.2 FTS ranking in `searchTweets` (bm25 hits first, substring fallback)
  - [x] 6.3 `twillot sql` / `twillot index`; MCP `query_sql` with schema in
    its description
  - [x] 6.4 Tests (index, ranking, read-only, CLI, MCP); docs

- [x] 7. Proposals — _Req 5_
  - [x] 7.1 `utils/agent-proposals.ts`: format, build/parse/plan, tests
  - [x] 7.2 CLI `propose` / `proposals`; MCP `propose_changes`;
    `mirror_info.pending_proposals`; `organize` prompt queues a proposal
  - [x] 7.3 Extension: `libs/agent-proposals.ts` (list/plan/apply/remove) +
    `AgentProposals.tsx` review UI on the Export page; tests

- [x] 8. Digest — _Req 6_
  - [x] 8.1 `digest.ts`: `buildReport` (window vs earlier windows), `runDigest`
    via `claude -p` with fallback, launchd plist / cron line
  - [x] 8.2 `twillot report` / `twillot digest [--out] [--schedule]`; tests;
    docs

## Later

- Semantic search (embeddings via sqlite-vec) — needs an embedding model.
