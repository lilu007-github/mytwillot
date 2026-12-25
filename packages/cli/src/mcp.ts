/**
 * MCP server (stdio) over the agent mirror. Agents search, summarize and
 * analyze read-only. The one write, propose_changes, only queues a proposal
 * file; the user reviews and applies it in the extension.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import type { AgentTweet } from 'utils/agent-mirror'
import { countUnsure, MAX_PROPOSAL_CHANGES } from 'utils/agent-proposals'

import {
  createDatasetLoader,
  loadIndex,
  UsageError,
  type Dataset,
} from './data'
import { getTweets, searchTweets } from './query'
import { stats, trends } from './trends'
import { listProposals, writeProposal } from './proposals'
import { MAX_SQL_ROWS, openIndex, SCHEMA_DOC, type XMarkIndex } from './sqlite'
import { findBooks, scanBooks } from './books'
import { readGoals, TRIAGE_CATEGORIES, triageQueue } from './triage'

const CATEGORY = z
  .enum(['all', 'bookmarks', 'likes', 'posts', 'replies', 'media'])
  .optional()
  .describe(
    'Data type; default all (a tweet both bookmarked and liked appears once)',
  )

const FILTERS = {
  category: CATEGORY,
  folder: z
    .string()
    .optional()
    .describe('Folder path, case-insensitive; "AI" also matches "AI/LLM"'),
  unsorted: z.boolean().optional().describe('Only items not in any folder'),
  tag: z.string().optional(),
  untagged: z.boolean().optional().describe('Only items without tags'),
  author: z.string().optional().describe('Author screen name'),
  since: z
    .string()
    .optional()
    .describe('Relative (7d, 2w, 3m, 1y) or absolute (2026-01-01, 2026-01)'),
  until: z.string().optional().describe('Same formats as since; inclusive'),
  has: z.enum(['media', 'link', 'thread', 'quote']).optional(),
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false }

function result(value: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  }
}

function clip(text: string, max: number) {
  return text.length > max ? text.slice(0, max) + '…' : text
}

/** Search hits: enough to judge relevance; get_tweets has everything. */
function brief(t: AgentTweet, full: boolean) {
  return {
    id: t.id,
    url: t.url,
    category: t.category,
    created_at: t.created_at,
    author: t.author.screen_name,
    folder: t.folder,
    tags: t.tags,
    ...(t.ai_summary ? { ai_summary: t.ai_summary } : {}),
    text: full ? t.text : clip(t.text, 500),
    ...(full
      ? { thread: t.thread }
      : t.thread.length
        ? { thread_length: t.thread.length }
        : {}),
    ...(t.quoted
      ? {
          quoted: {
            author: t.quoted.author,
            text: full ? t.quoted.text : clip(t.quoted.text, 200),
          },
        }
      : {}),
    likes: t.metrics.likes,
  }
}

export function createServer(dir: string, account?: string) {
  const load = createDatasetLoader(dir, account)

  // The SQLite index follows the dataset: reopened (and rebuilt if stale)
  // whenever the loader hands back a fresh dataset.
  let index: XMarkIndex | null = null
  let indexError = ''
  let indexFor: Dataset | null = null
  const getIndex = () => {
    const ds = load()
    if (ds !== indexFor) {
      index?.close()
      try {
        index = openIndex(ds)
        indexError = index ? '' : 'Node 22.13+ built-in SQLite is unavailable'
      } catch (err) {
        index = null
        indexError = (err as Error).message
      }
      indexFor = ds
    }
    return index
  }
  const server = new McpServer({ name: 'xmark', version: '0.1.0' })

  server.registerTool(
    'mirror_info',
    {
      title: 'Mirror info',
      description:
        "Which X accounts are mirrored, when the mirror was last refreshed, and item counts. Check this first: data is only as fresh as the extension's last mirror.",
      annotations: READ_ONLY,
    },
    async () => {
      const ds = load()
      return result({
        active_account: ds.account,
        accounts: loadIndex(dir).accounts,
        folders: ds.folders.length,
        tags: ds.tags.length,
        pending_proposals: listProposals(ds)
          .filter((p) => p.proposal)
          .map((p) => ({
            id: p.proposal!.id,
            title: p.proposal!.title,
            changes: p.proposal!.changes.length,
          })),
      })
    },
  )

  server.registerTool(
    'search_tweets',
    {
      title: 'Search saved tweets',
      description:
        'Search the user\'s saved X bookmarks / likes / posts. Query: space-separated terms (all must match, case-insensitive substring over text, thread, quoted tweet, author, folder, tags, AI summary), "quoted phrases", -excluded, from:user, since:/until:. Empty query lists by filters. Texts are clipped unless full=true; use get_tweets for complete items.',
      inputSchema: {
        query: z.string().optional(),
        ...FILTERS,
        sort: z
          .enum(['relevance', 'date', 'engagement'])
          .optional()
          .describe(
            'Default: relevance with a query, else date (newest first)',
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Default 20'),
        offset: z.number().int().min(0).optional(),
        full: z.boolean().optional().describe('Include full text and threads'),
      },
      annotations: READ_ONLY,
    },
    async ({ full, ...opts }) => {
      const res = searchTweets(load().tweets, opts, getIndex()?.ftsSearch)
      return result({
        total: res.total,
        offset: res.offset,
        returned: res.items.length,
        items: res.items.map((t) => brief(t, !!full)),
      })
    },
  )

  server.registerTool(
    'get_tweets',
    {
      title: 'Get tweets',
      description:
        'Full records (text, whole thread, quoted tweet, media, metrics, folder, tags, AI summary, note) for tweet ids or x.com status URLs.',
      inputSchema: {
        ids: z.array(z.string()).min(1).max(200),
      },
      annotations: READ_ONLY,
    },
    async ({ ids }) => result(getTweets(load().tweets, ids)),
  )

  server.registerTool(
    'list_folders',
    {
      title: 'List folders',
      description: 'Bookmark folders with full paths and item counts.',
      annotations: READ_ONLY,
    },
    async () => result(load().folders),
  )

  server.registerTool(
    'list_tags',
    {
      title: 'List tags',
      description: 'User tags with item counts.',
      annotations: READ_ONLY,
    },
    async () => result(load().tags),
  )

  server.registerTool(
    'stats',
    {
      title: 'Statistics',
      description:
        'Totals by category and month, date range, top authors / folders / tags, for the filtered set.',
      inputSchema: {
        ...FILTERS,
        top: z.number().int().min(1).max(100).optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ top, ...filters }) => result(stats(load().tweets, filters, top)),
  )

  server.registerTool(
    'trends',
    {
      title: 'Topic trends',
      description:
        'Per period (week / month / quarter / year): item count, top terms (document frequency, stopwords removed, Chinese and English), hashtags and authors; plus "rising" terms whose share in the latest period is at least 2x their earlier average. Use it to see what the user has been paying attention to and how that shifted.',
      inputSchema: {
        ...FILTERS,
        period: z.enum(['week', 'month', 'quarter', 'year']).optional(),
        top: z.number().int().min(1).max(50).optional().describe('Default 10'),
      },
      annotations: READ_ONLY,
    },
    async (opts) => result(trends(load().tweets, opts)),
  )

  server.registerTool(
    'query_sql',
    {
      title: 'Read-only SQL',
      description:
        'Run one read-only SQLite query over the saved items for analysis the other tools do not cover (custom grouping, joins, counts over time). Prefer search_tweets / stats / trends when they fit.\n\n' +
        SCHEMA_DOC,
      inputSchema: {
        sql: z.string().min(1).describe('A single SELECT (or WITH ... SELECT)'),
        max_rows: z
          .number()
          .int()
          .min(1)
          .max(MAX_SQL_ROWS)
          .optional()
          .describe('Default 100'),
      },
      annotations: READ_ONLY,
    },
    async ({ sql, max_rows }) => {
      const idx = getIndex()
      if (!idx) {
        throw new UsageError(`SQL is unavailable: ${indexError}`)
      }
      const res = idx.sql(sql, max_rows ?? 100)
      // Keep huge text cells from flooding the context.
      const rows = res.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [
            k,
            typeof v === 'string' ? clip(v, 2000) : v,
          ]),
        ),
      )
      return result({ ...res, rows, returned: rows.length })
    },
  )

  server.registerTool(
    'propose_changes',
    {
      title: 'Propose folder / tag changes',
      description:
        'Queue folder moves and tag edits for the user\'s bookmarks. Nothing changes immediately: the proposal is saved for the user, who reviews each change in the extension (Export → Agent access → Proposals) and applies the ones they accept. Use tweet ids from search_tweets. folder may be an existing folder name, a new name, or a "Parent/Child" path; missing folders are created on apply (prefer existing folders and nesting). Folder names are unique per account: a path that puts an existing name under a different parent is rejected, so pick a distinct name. Folders apply to bookmarks only; tags to any item. Give each change a short reason. Set unsure=true only where you genuinely hesitated between two destinations (normally under a tenth of the changes; flagging everything flags nothing) and say in reason what the alternative was: the user checks those first. Leave out items you cannot judge at all. Invalid input is rejected with a list of problems to fix.',
      inputSchema: {
        title: z
          .string()
          .min(1)
          .describe('Short label, e.g. "Sort 80 unsorted AI bookmarks"'),
        summary: z
          .string()
          .optional()
          .describe('What the proposal does overall and why'),
        folders: z
          .array(
            z.object({
              name: z.string(),
              parent: z.string().nullable().optional(),
            }),
          )
          .optional()
          .describe('New folders (optional; paths in changes also create)'),
        changes: z
          .array(
            z.object({
              id: z.string().describe('Tweet id'),
              folder: z.string().optional(),
              add_tags: z.array(z.string()).optional(),
              remove_tags: z.array(z.string()).optional(),
              reason: z.string().optional(),
              unsure: z
                .boolean()
                .optional()
                .describe('Hesitated; reason must name the alternative'),
            }),
          )
          .min(1)
          .max(MAX_PROPOSAL_CHANGES),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      const { proposal } = writeProposal(load(), input)
      return result({
        id: proposal.id,
        changes: proposal.changes.length,
        unsure: countUnsure(proposal),
        new_folders: proposal.folders,
        next: 'Tell the user to review it in the extension: Export → Agent access → Proposals.',
      })
    },
  )

  server.registerTool(
    'triage_queue',
    {
      title: 'Triage queue',
      description:
        "Saved items the user hasn't triaged yet, most recently saved first, with repeated saves of the same material (same link, X article or quoted tweet) grouped, plus the user's goal files. Judge each group against the goals as act (use now), ref (useful later) or skip; then queue the verdicts as tags with propose_changes (tag names are in tags). saved_count = how many times this material was saved overall; already = an earlier verdict on the same material, to reuse. No goals = ask the user for theirs and suggest `xmark goals add <file>`.",
      inputSchema: {
        category: z
          .enum(TRIAGE_CATEGORIES)
          .optional()
          .describe('Default bookmarks'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('Groups to return; default 30'),
      },
      annotations: READ_ONLY,
    },
    async (opts) => {
      const queue = triageQueue(load().tweets, opts)
      return result({
        goals: readGoals(),
        ...queue,
        groups: queue.groups.map((g) => ({
          ...g,
          items: g.items.map((t) => brief(t, false)),
        })),
      })
    },
  )

  server.registerTool(
    'find_books',
    {
      title: 'Find books in my library',
      description:
        'Check whether the user already has books, by title, in their local ebook folders (file names only; contents are never read). Pass the titles you found in tweets, optionally with the author; if a book has both a Chinese and an English title, pass both as separate queries. match: exact = they have it; possible = similar name, check title and author before saying so. No matches = not in the library. path is relative to the library folder.',
      inputSchema: {
        queries: z.array(z.string().min(1).max(300)).min(1).max(30),
      },
      annotations: READ_ONLY,
    },
    async ({ queries }) => {
      const { books, notes } = scanBooks()
      return result({
        total: books.length,
        notes,
        results: books.length ? findBooks(books, queries) : [],
      })
    },
  )

  server.registerPrompt(
    'triage',
    {
      title: 'Triage new saves against my goals',
      description:
        'Go through untriaged bookmarks with me, judge each against my goals, and queue verdict tags for review.',
      argsSchema: {
        category: z
          .string()
          .optional()
          .describe('bookmarks (default) or likes'),
        limit: z
          .string()
          .optional()
          .describe('Groups to go through; default 30'),
      },
    },
    ({ category, limit }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Using the xmark tools, call triage_queue (category ${category || 'bookmarks'}, limit ${limit || '30'}). ` +
              'If goals is empty, ask me for my 2-5 current goals first and suggest saving them with `xmark goals add <file>`. ' +
              'For each group give a verdict: act (directly serves a current goal; at most 3 per session, demote the rest to ref), ref (useful later), or skip (unrelated to my goals, or saved out of fear of missing out). ' +
              'Every reason must cite the specific goal it serves or does not. Mention repeats ("saved N times") and reuse an earlier verdict when already is set. ' +
              'If any items name specific books, call find_books once with all the titles and note the answer in the reason: exact = already have it (give the path), possible = may have it (give the file name), none = not in the library. If it has no folders configured, skip this. Owning a book does not change the verdict. ' +
              'Show a table: #, link, one-line gist, verdict, reason. Wait for my corrections. ' +
              'After I confirm, call propose_changes adding the matching tag from tags to every item in each group (reason = the verdict reason; unsure=true where the verdict was a close call and I did not settle it), titled "Triage <today> (<n> items)", ' +
              'and remind me to apply it in the extension: Export → Agent access → Proposals.',
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'digest',
    {
      title: 'Reading digest',
      description: 'Summarize what was saved in a period, grouped by theme.',
      argsSchema: {
        since: z.string().optional().describe('Default 7d'),
        topic: z
          .string()
          .optional()
          .describe('Optional focus, e.g. "AI agents"'),
      },
    },
    ({ since, topic }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Using the xmark tools, build a digest of what I saved since ${since || '7d'}` +
              (topic ? `, focused on ${topic}` : '') +
              '. Call trends (period week) and search_tweets with full=true (page with offset if needed). ' +
              'Group items into themes; for each theme give the key ideas in 2-4 bullets with links to the source tweets. ' +
              'End with what is new or rising compared with earlier periods, and 3 things worth reading in depth.',
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'organize',
    {
      title: 'Organize unsorted bookmarks',
      description:
        'Propose folders and tags for unsorted bookmarks, queued for review in the extension.',
      argsSchema: {
        limit: z
          .string()
          .optional()
          .describe('How many unsorted items; default 100'),
      },
    },
    ({ limit }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Using the xmark tools, call list_folders and list_tags, then search_tweets with unsorted=true, category=bookmarks, limit=${limit || '100'}. ` +
              'Assign each item to an existing folder when one fits, otherwise propose a small number of new folders (prefer nesting under existing ones). ' +
              'Show me a table: tweet link, one-line gist, proposed folder, proposed tags, and list any new folders with a one-line purpose each. ' +
              'Then call propose_changes with the same assignments (a reason per change; unsure=true where you hesitated between two folders, naming the other one in the reason) so I can review and apply them in the extension.',
          },
        },
      ],
    }),
  )

  return server
}

export async function runMcpServer(dir: string, account?: string) {
  const server = createServer(dir, account)
  await server.connect(new StdioServerTransport())
}
