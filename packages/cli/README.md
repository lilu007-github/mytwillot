# xmark CLI / MCP server

Query your X bookmarks, likes and posts from the terminal or from any MCP
client (Claude Code, Claude Desktop, …) — for research, summaries, organizing
and spotting trends in what you read.

The browser extension keeps your data in IndexedDB, which nothing outside the
browser can read. So the extension **mirrors** it as plain files into a folder
you choose, and this CLI reads that folder. Read-only; nothing leaves your
machine. Agents can't change your data: organizing suggestions are queued as
proposals that you review and apply in the extension.

中文使用指南：[docs/agent-access.md](../../docs/agent-access.md)

## Setup

1. In the extension: **Export → Agent access (CLI / MCP) → Choose mirror
   folder**. The mirror refreshes whenever the options page opens and every
   15 minutes while it stays open; "Mirror now" forces it.
2. Build the CLI and point it at that folder:

   ```bash
   pnpm install
   pnpm --filter xmark-cli build
   node packages/cli/dist/xmark.mjs init ~/xmark-mirror
   ```

   Optional: `cd packages/cli && pnpm link --global` to get a `xmark`
   command. The folder can also come from `--data <dir>` or `$XMARK_DATA`.

3. Hook it into an agent:

   ```bash
   # Claude Code
   claude mcp add xmark -- node /abs/path/packages/cli/dist/xmark.mjs mcp
   ```

   Claude Desktop (`claude_desktop_config.json`):

   ```json
   {
     "mcpServers": {
       "xmark": {
         "command": "node",
         "args": ["/abs/path/packages/cli/dist/xmark.mjs", "mcp"]
       }
     }
   }
   ```

## Commands

```bash
xmark search "claude agents" --since 30d         # all terms must match
xmark search '"vector database" -pinecone from:simonw'
xmark search --folder AI --sort engagement --limit 50
xmark search --unsorted --category bookmarks -f md   # Markdown, full text
xmark show 1811044379643293932 https://x.com/a/status/123
xmark folders | xmark tags | xmark accounts
xmark stats --since 1y
xmark trends --period month --since 6m           # topics + rising terms
xmark sql "select author, count(*) n from tweets group by 1 order by 2 desc limit 10"
xmark sql --schema                               # tables and columns
xmark index --rebuild                            # force-rebuild the SQLite index
xmark report                                     # last 7 days: signals + items, no AI
xmark digest --out ~/Notes/digests               # AI digest via `claude -p`
xmark digest --schedule --out ~/Notes/digests    # weekly (macOS launchd)
xmark propose plan.json                          # queue folder/tag changes for review
xmark proposals                                  # proposals not yet reviewed
xmark goals add ~/notes/goals.md                 # files triage judges by
xmark triage                                     # untriaged saves, repeats grouped
xmark books add ~/Books                          # ebook folders to check titles against
xmark books find "High Output Management"        # do I already have it?
```

Search uses a SQLite FTS5 index built from the mirror on first use and
rebuilt when the mirror changes (`~/.cache/xmark`, or `$XMARK_CACHE_DIR`).
Chinese is word-segmented before indexing; hits rank by bm25, and
substring-only matches still appear after them. `xmark sql` runs read-only
SQL over the same index; wrap search words in `fts_query()` to use full-text
search from SQL. Needs Node 22.13+ (built-in `node:sqlite`); older Node falls
back to scanning.

Filters (search / stats / trends): `--category`, `--folder` (includes
subfolders), `--unsorted`, `--tag`, `--untagged`, `--author`, `--since`,
`--until` (`7d`, `2w`, `3m`, `1y`, `2026-01-01`, `2026-01`), `--has
media|link|thread|quote`. Output: `--format text|md|json` or `--json`. Several
accounts mirrored? Pick one with `--account <screen_name>`; default is the most
recently mirrored.

## Proposals (agent write-back)

Agents never modify the extension's data. `xmark propose` and the MCP tool
`propose_changes` validate a change list against the mirror and write it to
`accounts/<owner_id>/proposals/<id>.json`. The extension lists it under
Export → Agent proposals, shows each change against the current data, applies
only the ticked ones (creating missing folders/tags), deletes the file and
re-mirrors.

```json
{
  "title": "Sort AI bookmarks",
  "summary": "optional",
  "changes": [
    { "id": "1811044379643293932", "folder": "AI/Agents", "add_tags": ["mcp"], "remove_tags": ["todo"], "reason": "about MCP servers" }
  ]
}
```

`folder` is an existing name, a new name, or a `Parent/Child` path (missing
folders are created on apply). Folder names are unique per account, so a path
that puts an existing name under a different parent (`Eng/Learn` when
`AI/Learn` exists) is rejected; reuse the existing path or pick another name.
Folders apply to bookmarks only; tags to any item. Unknown tweet ids are
rejected. Set `"unsure": true` on a change you hesitated over; it then needs a
`reason` naming the alternative, and the extension lists it first for review.
Format: `packages/utils/agent-proposals.ts`.

## Triage

Judge new saves against your own goals, a few minutes a day. `xmark goals
add <file>` points triage at one or more Markdown/text files you maintain
elsewhere (stored in `~/.config/xmark/config.json` under `goals`; XMark never
parses them, it hands the text to the model; 64 KB per file). `xmark triage`
lists bookmarks (`--category likes` for likes) that have none of the verdict
tags, most recently saved first, with repeated saves of the same material
grouped: same external link (tracking params ignored), same X article, or the
same tweet quoted or linked. Tweets with more than 3 links don't group by
link. Each group shows how often that material was saved overall and any
earlier verdict.

Verdicts are plain tags — `马上用` (act now), `参考` (reference), `放过`
(skip) by default; rename them with `triage_tags` in the config. In Claude
Code, the `triage` prompt walks the queue, judges each group against the
goals, and queues the tags with `propose_changes` for review. Save order
comes from the mirror's `sort_index`; mirrors written before it existed fall
back to post time.

## Books

`xmark books add <folder>` registers local ebook folders (stored in
`~/.config/xmark/config.json` under `books`), so triage can tell you when a
recommended book is already on your disk. Folders are scanned recursively for
`pdf`, `epub`, `mobi` and `azw3` on every call. Only file names are read,
never contents, so cloud folders (OneDrive, iCloud) don't start downloading,
and nothing in the folder is changed.

- `xmark books`: folders, totals, skipped folders
- `xmark books find <title>`: `exact` = you have it; `possible` = similar
  name, check it yourself
- `xmark books dupes`: files with the same title (lists only)

Names and paths of matching books are shown to the model through `find_books`;
the full list is not.

## Report and digest

`xmark report` (no AI) lists what was saved in a window (default `--since
7d`, bookmarks + likes; `--category all` for everything) with top terms,
hashtags, authors, folders and terms rising against the previous windows of
the same length. `xmark digest` pipes that report to `claude -p` (no tools,
no MCP servers, no saved session) for a written digest — `--model`, `--claude
<path>`, `--no-llm`; falls back to the plain report if `claude` is missing or
fails. `--out <dir>` saves `xmark-digest-YYYY-MM-DD.md`. `--schedule`
installs a weekly launchd job (`--weekday 0-6`, default Monday; `--hour`,
default 9; log in `~/Library/Logs/xmark-digest.log`), `--unschedule` removes
it; on other systems it prints a crontab line. Dates are tweet creation
times, not when you saved them.

## MCP tools

| Tool | Purpose |
| --- | --- |
| `mirror_info` | Accounts, last mirror time, counts, pending proposals — data freshness |
| `search_tweets` | Same query language and filters as `xmark search` |
| `get_tweets` | Full records (thread, quoted tweet, media, metrics) by id/URL |
| `list_folders`, `list_tags` | Organization with counts |
| `stats` | Totals by category/month, top authors/folders/tags |
| `trends` | Per-period top terms (Chinese + English), hashtags, authors; rising terms |
| `query_sql` | Read-only SQL over the index (schema in the tool description) |
| `find_books` | Which of the given titles are already in the user's local ebook folders (file names only) |
| `triage_queue` | Untriaged saves, newest first, repeats grouped, plus the user's goal files and verdict tag names |
| `propose_changes` | Queue folder/tag changes for review in the extension (the only write; never touches data) |

Prompts: `digest` (themed summary of a period), `organize` (propose folders
and tags for unsorted bookmarks, then queue them with `propose_changes`) and
`triage` (judge untriaged saves against your goals, then queue verdict tags).

## Data format

See the `README.md` the extension writes into the mirror folder, or
`packages/utils/agent-mirror.ts` (`AGENT_MIRROR_SCHEMA`). One JSON object per
line in `accounts/<owner_id>/tweets.jsonl`, so `jq`, DuckDB or a script can
read it too:

```bash
jq -r 'select(.folder=="AI") | .url' accounts/*/tweets.jsonl
duckdb -c "select author.screen_name, count(*) from 'accounts/*/tweets.jsonl' group by 1 order by 2 desc limit 10"
```
