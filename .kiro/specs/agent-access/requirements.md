# Requirements: Agent Access (CLI / MCP)

## Introduction

Users want AI agents and scripts to use their saved X data for research,
summaries, organizing and spotting trends. The data lives in the extension's
IndexedDB, which nothing outside the browser can read. This feature mirrors it
to plain files and adds a read-only CLI and MCP server over that mirror.

## Requirements

### 1. Data mirror

**User Story:** As a user, I want my bookmarks, likes and posts written to a
local folder I choose, so tools outside the browser can read them.

1. WHEN the user chooses a mirror folder in Export → "Agent access" THEN the
   extension SHALL write the current account's data there immediately.
2. The mirror SHALL contain `index.json`, `README.md` and, per account,
   `tweets.jsonl`, `folders.json`, `tags.json`, `meta.json` in the format of
   `packages/utils/agent-mirror.ts` (versioned by `AGENT_MIRROR_SCHEMA`).
3. WHILE the options page is open and folder permission is granted, the mirror
   SHALL refresh on page load and every 15 minutes without prompting.
4. Unchanged files SHALL NOT be rewritten.
5. Mirroring account A SHALL keep other accounts' entries in `index.json`.
6. IF permission was revoked THEN auto-refresh SHALL skip silently and the UI
   SHALL show a reconnect hint.

### 2. CLI

**User Story:** As a user, I want to search and analyze my saved tweets from
the terminal.

1. `xmark init <dir>` SHALL remember the mirror folder; `--data` and
   `$XMARK_DATA` SHALL override it.
2. `search` SHALL support terms (all must match), "phrases", `-exclusions`,
   `from:`, `since:`/`until:`, and filters for category, folder (with
   subfolders), unsorted, tag, untagged, author, date range and content type;
   sorting by relevance, date or engagement; paging.
3. `show`, `folders`, `tags`, `accounts`, `stats` and `trends` SHALL be
   available; every command SHALL support text, Markdown (where it applies)
   and JSON output.
4. A tweet both bookmarked and liked SHALL appear once unless a category is
   chosen.
5. Bad input SHALL exit with code 2 and a message saying how to fix it.

### 3. MCP server

**User Story:** As a user, I want Claude Code / Claude Desktop to query my
saved tweets directly.

1. `xmark mcp` SHALL serve stdio MCP with read-only tools: `mirror_info`,
   `search_tweets`, `get_tweets`, `list_folders`, `list_tags`, `stats`, `trends`.
2. It SHALL pick up a refreshed mirror without restarting.
3. It SHALL offer `digest` and `organize` prompts.
4. Invalid arguments SHALL come back as tool errors, not crash the server.

### 4. Full-text index and SQL

**User Story:** As a user, I want better-ranked search and the freedom to ask
ad-hoc analytical questions, so agents aren't limited to the preset tools.

1. The CLI SHALL derive a SQLite index (FTS5) from the mirror, outside the
   mirror folder, and rebuild it when the mirror changes.
2. Search SHALL rank full-text hits (Chinese segmented, prefix-matched) by
   bm25 and still return substring-only matches after them.
3. `xmark sql` and the `query_sql` MCP tool SHALL run read-only SQL over the
   index; writes SHALL be rejected; results SHALL be row-capped.
4. Without Node's built-in SQLite, search SHALL fall back to scanning and SQL
   SHALL explain the Node version requirement.

### 5. Reviewed write-back (proposals)

**User Story:** As a user, I want an agent's organizing suggestions applied
without retyping them, but never without my say.

1. Agents SHALL only queue proposals (`xmark propose`, MCP
   `propose_changes`) as files in the mirror folder; the CLI SHALL NOT modify
   extension data.
2. Proposals SHALL be validated against the mirror (known tweets, folder moves
   only on bookmarks, name limits) and rejected with a list of problems.
3. The extension SHALL summarize the changes against current data by target
   folder (or tag edits) with counts, flagging moves out of another folder.
   Groups SHALL be collapsed, expandable to single changes (reason, tags +/−)
   and tickable as a whole; gone / already-applied items are listed apart.
4. It SHALL apply only the ticked changes, create only the folders and tags
   those need, then delete the proposal and re-mirror.
5. The last apply SHALL be undoable as a whole until the page is reloaded.
   Undo SHALL leave alone anything changed since, and remove created folders
   and tags only when unused.

### 6. Periodic digest

**User Story:** As a user tracking trends, I want a weekly written digest of
what I saved, delivered into my notes without asking each time.

1. `xmark report` SHALL summarize a window (default 7 days, bookmarks +
   likes): items, top terms/hashtags/authors/folders, and terms rising against
   earlier windows of the same length — no AI.
2. `xmark digest` SHALL send only that report to `claude -p` (no tools, no
   MCP servers) and fall back to the plain report when Claude is missing or
   fails; `--out` SHALL save a dated Markdown file.
3. `xmark digest --schedule` SHALL install a weekly job (launchd on macOS,
   a printed crontab line elsewhere); `--unschedule` SHALL remove it.

