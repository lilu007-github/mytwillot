import { readFileSync, realpathSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { countUnsure, ProposalError } from 'utils/agent-proposals'

import {
  expandHome,
  loadDataset,
  loadIndex,
  readConfig,
  resolveDataDir,
  saveDataDir,
  updateConfig,
  UsageError,
  type Dataset,
} from './data'
import {
  countsTable,
  sqlTable,
  json,
  tweetsMarkdown,
  tweetsText,
  type Format,
} from './format'
import { getTweets, searchTweets, type SortOrder } from './query'
import {
  MAX_SQL_ROWS,
  openIndex,
  requireIndex,
  SCHEMA_DOC,
  type XMarkIndex,
} from './sqlite'
import { stats, trends, type Period } from './trends'
import { listProposals, writeProposal } from './proposals'
import { buildReport, findClaude, runDigest, scheduleDigest } from './digest'
import { runMcpServer } from './mcp'
import { duplicateBooks, findBooks, scanBooks, type Book } from './books'
import {
  readGoals,
  TRIAGE_CATEGORIES,
  triageQueue,
  type TriageQueue,
} from './triage'

export const VERSION = '0.1.0'

const HELP = `xmark — query your XMark bookmarks mirror

Usage: xmark <command> [options]

Commands:
  init <dir>            Remember the mirror folder chosen in the extension
  accounts              Mirrored accounts and when they were last refreshed
  search [query]        Search saved tweets (terms, "phrases", -exclude,
                        from:user, since:/until:)
  show <id|url>...      Full tweets with threads
  folders               Folders with counts
  tags                  Tags with counts
  stats                 Totals, months, top authors / folders / tags
  trends                Topics per period and rising terms
  sql <query>           Read-only SQL over the local SQLite index
                        (--schema lists tables and columns)
  index                 Show the local search index (--rebuild to force)
  report                What you saved in a period (default 7d): signals,
                        rising terms, items — Markdown, no AI
  digest                AI-written digest of that report via \`claude -p\`
                        (--out <dir> to save; --schedule for weekly)
  propose <file|->      Queue folder/tag changes (JSON) for review in the
                        extension; nothing changes until you apply them there
  proposals             Proposals waiting for review
  triage                Saved items not yet triaged, newest saves first,
                        repeated saves of the same material grouped
  goals [add|rm <file>] Goal files triage judges by (list, add, remove)
  books [add|rm <dir>]  Ebook folders to check saved book titles against
                        (reads file names only)
  books find <title>    Is this book already in them?
  books dupes           Files that look like the same book
  mcp                   Run the MCP server on stdio (for Claude Code etc.)

Filters (search, stats, trends):
  --category <c>        all | bookmarks | likes | posts | replies | media
  --folder <path>       Folder (includes subfolders)   --unsorted
  --tag <name>          Tag                            --untagged
  --author <name>       Author screen name
  --since <when>        7d, 2w, 3m, 1y, 2026-01-01, 2026-01
  --until <when>
  --has <what>          media | link | thread | quote

search:   --sort relevance|date|engagement  --limit <n> (20)  --offset <n>
          --full (whole text and threads)
sql:      --limit <n> (200) rows
triage:   --category bookmarks|likes (bookmarks)  --limit <n> (30) groups
trends:   --period week|month|quarter|year (month)  --top <n> (10)
report:   --since (7d)  --category (bookmarks+likes; all = everything)
digest:   report options, --out <dir>  --no-llm  --model <m>  --claude <path>
          --schedule [--weekday 0-6 (1=Mon)] [--hour 0-23 (9)]  --unschedule
Output:   --format text|md|json  (--json = --format json)
Global:   --data <dir> (or $XMARK_DATA)  --account <screen_name|id>
          -h, --help  -v, --version`

const OPTIONS = {
  data: { type: 'string' },
  account: { type: 'string' },
  category: { type: 'string' },
  folder: { type: 'string' },
  unsorted: { type: 'boolean' },
  tag: { type: 'string' },
  untagged: { type: 'boolean' },
  author: { type: 'string' },
  since: { type: 'string' },
  until: { type: 'string' },
  has: { type: 'string' },
  sort: { type: 'string' },
  limit: { type: 'string' },
  offset: { type: 'string' },
  full: { type: 'boolean' },
  period: { type: 'string' },
  top: { type: 'string' },
  format: { type: 'string', short: 'f' },
  json: { type: 'boolean' },
  schema: { type: 'boolean' },
  rebuild: { type: 'boolean' },
  out: { type: 'string' },
  'no-llm': { type: 'boolean' },
  model: { type: 'string' },
  claude: { type: 'string' },
  schedule: { type: 'boolean' },
  unschedule: { type: 'boolean' },
  weekday: { type: 'string' },
  hour: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const

function oneOf<T extends string>(
  name: string,
  value: string | undefined,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined) return undefined
  if (!allowed.includes(value as T)) {
    throw new UsageError(`--${name} must be one of: ${allowed.join(', ')}`)
  }
  return value as T
}

function int(name: string, value: string | undefined) {
  if (value === undefined) return undefined
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) {
    throw new UsageError(`--${name} must be a non-negative integer`)
  }
  return n
}

/** Runs one command; returns the text to print. */
export async function run(argv: string[]): Promise<string | null> {
  const { values: o, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  })
  const [command, ...args] = positionals
  if (o.version) return VERSION
  if (o.help || !command || command === 'help') return HELP

  const format: Format =
    oneOf('format', o.json ? 'json' : o.format, [
      'text',
      'md',
      'json',
    ] as const) || 'text'
  const filters = {
    category: oneOf('category', o.category, [
      'all',
      'bookmarks',
      'likes',
      'posts',
      'replies',
      'media',
    ] as const),
    folder: o.folder,
    unsorted: o.unsorted,
    tag: o.tag,
    untagged: o.untagged,
    author: o.author,
    since: o.since,
    until: o.until,
    has: oneOf('has', o.has, ['media', 'link', 'thread', 'quote'] as const),
  }

  if (command === 'init') {
    if (!args[0]) throw new UsageError('Usage: xmark init <mirror folder>')
    const dir = saveDataDir(args[0])
    let note = ''
    try {
      const n = loadIndex(dir).accounts.length
      note = `Found ${n} mirrored account${n === 1 ? '' : 's'}.`
    } catch (err) {
      note = `Note: ${(err as Error).message}`
    }
    return `Saved mirror folder: ${dir}\n${note}`
  }

  if (command === 'goals') return goalsCommand(args, format)
  if (command === 'books') return booksCommand(args, format)

  if (command === 'digest' && o.unschedule) return scheduleDigest(null, true)

  const dir = resolveDataDir(o.data)
  if (command === 'mcp') {
    await runMcpServer(dir, o.account)
    return null
  }
  if (command === 'accounts') {
    const accounts = loadIndex(dir).accounts
    if (format === 'json') return json(accounts)
    return accounts
      .map(
        (a) =>
          `@${a.screen_name || '?'} (${a.owner_id})  ${a.total} items, mirrored ${a.exported_at}`,
      )
      .join('\n')
  }

  const ds = loadDataset(dir, o.account)

  switch (command) {
    case 'search': {
      const index = tryIndex(ds)
      const res = searchTweets(
        ds.tweets,
        {
          ...filters,
          query: args.join(' '),
          sort: oneOf<SortOrder>('sort', o.sort, [
            'relevance',
            'date',
            'engagement',
          ]),
          limit: int('limit', o.limit),
          offset: int('offset', o.offset),
        },
        index?.ftsSearch,
      )
      index?.close()
      if (format === 'json') return json(res)
      if (format === 'md') return tweetsMarkdown(res.items)
      if (!res.total) return 'No matches.'
      const shown = `${res.items.length ? res.offset + 1 : 0}-${res.offset + res.items.length}`
      return `${tweetsText(res.items, o.full)}\n\n${shown} of ${res.total}`.trim()
    }
    case 'show': {
      if (!args.length) throw new UsageError('Usage: xmark show <id|url>...')
      const items = getTweets(ds.tweets, args)
      if (format === 'json') return json(items)
      if (format === 'md') return tweetsMarkdown(items)
      return tweetsText(items, true) || 'Not found.'
    }
    case 'folders':
      if (format === 'json') return json(ds.folders)
      return countsTable(
        ds.folders.map((f) => ({ key: f.path, count: f.count })),
      )
    case 'tags':
      if (format === 'json') return json(ds.tags)
      return countsTable(ds.tags.map((t) => ({ key: t.name, count: t.count })))
    case 'stats': {
      const s = stats(ds.tweets, filters, int('top', o.top))
      if (format === 'json') return json(s)
      return [
        `${s.total} items, ${s.range.first?.slice(0, 10) ?? '-'} → ${s.range.last?.slice(0, 10) ?? '-'}`,
        `By category: ${Object.entries(s.by_category)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ')}`,
        `\nBy month:\n${countsTable(s.by_month)}`,
        `\nTop authors:\n${countsTable(s.top_authors.map((a) => ({ ...a, key: '@' + a.key })))}`,
        `\nTop folders:\n${countsTable(s.top_folders)}`,
        `\nTop tags:\n${countsTable(s.top_tags)}`,
      ].join('\n')
    }
    case 'trends': {
      const t = trends(ds.tweets, {
        ...filters,
        period: oneOf<Period>('period', o.period, [
          'week',
          'month',
          'quarter',
          'year',
        ]),
        top: int('top', o.top),
      })
      if (format === 'json') return json(t)
      const keys = (rows: { key: string }[]) =>
        rows.map((r) => r.key).join(', ')
      const lines = t.buckets.map(
        (b) =>
          `${b.period}  (${b.count})\n  terms:    ${keys(b.top_terms)}` +
          (b.top_hashtags.length
            ? `\n  hashtags: ${keys(b.top_hashtags)}`
            : '') +
          `\n  authors:  ${keys(b.top_authors.map((a) => ({ key: '@' + a.key })))}`,
      )
      if (t.rising.length) {
        lines.push(
          `Rising in ${t.buckets[t.buckets.length - 1].period}: ` +
            t.rising
              .map((r) => `${r.term} (${r.recent}, ×${r.growth})`)
              .join(', '),
        )
      }
      return lines.join('\n\n') || 'No items in range.'
    }
    case 'sql': {
      if (o.schema) return SCHEMA_DOC
      const query = args.join(' ').trim()
      if (!query) {
        throw new UsageError('Usage: xmark sql "<SELECT ...>"  (or --schema)')
      }
      const index = requireIndex(ds)
      try {
        const res = index.sql(
          query,
          Math.min(int('limit', o.limit) ?? 200, MAX_SQL_ROWS),
        )
        if (format === 'json') return json(res)
        if (!res.rows.length) return '(no rows)'
        return (
          sqlTable(res.columns, res.rows) +
          `\n\n${res.rows.length} row${res.rows.length === 1 ? '' : 's'}` +
          (res.truncated ? ' (truncated; raise --limit)' : '')
        )
      } finally {
        index.close()
      }
    }
    case 'index': {
      const index = requireIndex(ds, { rebuild: o.rebuild })
      try {
        const { rows } = index.sql('SELECT count(*) AS n FROM tweets')
        return [
          `Index:  ${index.path}`,
          `Built:  ${index.builtAt}`,
          `Rows:   ${rows[0].n}`,
          `Mirror: ${ds.account.exported_at}`,
        ].join('\n')
      } finally {
        index.close()
      }
    }
    case 'report': {
      const r = buildReport(ds, {
        since: o.since,
        categories: reportCategories(filters.category),
        top: int('top', o.top),
      })
      if (format === 'json') {
        const { markdown, ...rest } = r
        return json({ ...rest, items: rest.items.map((t) => t.id) })
      }
      return r.markdown.trimEnd()
    }
    case 'digest': {
      if (o.schedule) {
        if (!o.out) {
          throw new UsageError('--schedule needs --out <folder for digests>')
        }
        const weekday = int('weekday', o.weekday) ?? 1
        const hour = int('hour', o.hour) ?? 9
        if (weekday > 6 || hour > 23) {
          throw new UsageError('--weekday is 0-6 (0 = Sunday), --hour 0-23')
        }
        return scheduleDigest({
          script: realpathSync(process.argv[1]),
          node: process.execPath,
          dataDir: dir,
          out: resolve(o.out),
          weekday,
          hour,
          claude: o.claude || findClaude(),
          account: o.account,
          extraArgs: [
            ...(o.since ? ['--since', o.since] : []),
            ...(o.category ? ['--category', o.category] : []),
            ...(o.model ? ['--model', o.model] : []),
            ...(o['no-llm'] ? ['--no-llm'] : []),
          ],
        })
      }
      const res = await runDigest(ds, {
        since: o.since,
        categories: reportCategories(filters.category),
        out: o.out,
        noLlm: o['no-llm'],
        model: o.model,
        claude: o.claude,
      })
      if (res.note) process.stderr.write(`xmark: ${res.note}\n`)
      return res.file
        ? `Wrote ${res.llm ? 'AI digest' : 'report'}: ${res.file}`
        : res.text.trimEnd()
    }
    case 'propose': {
      if (!args[0]) {
        throw new UsageError(
          'Usage: xmark propose <proposal.json | ->  (see packages/cli/README.md)',
        )
      }
      let input: unknown
      try {
        input = JSON.parse(readFileSync(args[0] === '-' ? 0 : args[0], 'utf8'))
      } catch (err) {
        throw new UsageError(`Can't read proposal: ${(err as Error).message}`)
      }
      const { proposal, file } = writeProposal(ds, input as any)
      if (format === 'json') return json({ ...proposal, file })
      return [
        `Proposal ${proposal.id}: ${proposal.changes.length} change(s), ${countUnsure(proposal)} unsure, ${proposal.folders.length} new folder(s).`,
        `Saved to ${file}`,
        'Review and apply it in the extension: Export → Agent access → Proposals.',
      ].join('\n')
    }
    case 'proposals': {
      const pending = listProposals(ds)
      if (format === 'json') return json(pending)
      if (!pending.length) return 'No pending proposals.'
      return pending
        .map(({ file, proposal: p, error }) =>
          p
            ? `${p.id}  ${p.title}  (${p.changes.length} changes, ${p.folders.length} new folders)`
            : `${file}  invalid: ${error}`,
        )
        .join('\n')
    }
    case 'triage': {
      const queue = triageQueue(ds.tweets, {
        category: oneOf('category', o.category, TRIAGE_CATEGORIES),
        limit: int('limit', o.limit),
      })
      const goals = readGoals()
      if (format === 'json') return json({ goals, ...queue })
      return triageText(queue, goals, format)
    }
    default:
      throw new UsageError(`Unknown command "${command}". Run xmark --help.`)
  }
}

function goalsCommand(args: string[], format: Format): string {
  const [action, file] = args
  const files = readConfig().goals || []
  if (action === 'add' || action === 'rm') {
    if (!file) throw new UsageError(`Usage: xmark goals ${action} <file>`)
    const path = expandHome(file)
    const next =
      action === 'add'
        ? [...files.filter((f) => expandHome(f) !== path), path]
        : files.filter((f) => expandHome(f) !== path)
    if (action === 'rm' && next.length === files.length) {
      throw new UsageError(`Not a goal file: ${path}`)
    }
    updateConfig({ goals: next })
    return `${action === 'add' ? 'Added' : 'Removed'} ${path} (${next.length} goal file${next.length === 1 ? '' : 's'})`
  }
  if (action) throw new UsageError('Usage: xmark goals [add|rm <file>]')
  const goals = readGoals(files)
  if (format === 'json') return json(goals)
  if (!goals.length) {
    return 'No goal files. Add one with: xmark goals add <file.md>'
  }
  return goals
    .map((g) => {
      const first = g.text.split('\n').find((l) => l.trim()) || ''
      return `${g.file}\n  ${g.note ? `(${g.note}) ` : ''}${first.trim()}`
    })
    .join('\n')
}

function booksCommand(args: string[], format: Format): string {
  const usage =
    'Usage: xmark books [add <folder> | rm <folder> | find <title> | dupes]'
  const [action, ...rest] = args
  const folders = readConfig().books || []

  if (action === 'add' || action === 'rm') {
    if (rest.length !== 1) throw new UsageError(usage)
    const path = expandHome(rest[0])
    const next = folders.filter((f) => expandHome(f) !== path)
    if (action === 'add') {
      if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
        throw new UsageError(`Not a folder: ${path}`)
      }
      next.push(path)
    } else if (next.length === folders.length) {
      throw new UsageError(`Not a book folder: ${path}`)
    }
    updateConfig({ books: next })
    return `${action === 'add' ? 'Added' : 'Removed'} ${path} (${next.length} book folder${next.length === 1 ? '' : 's'})`
  }

  const { books, notes } = scanBooks(folders)
  const withNotes = (text: string) => [text, ...notes].join('\n')
  const line = (b: Book) =>
    `${b.title}${b.author ? ` — ${b.author}` : ''} [${b.format}]\n    ${b.path}`

  if (action === 'find') {
    // One title per call, so it works without quotes.
    const query = rest.join(' ').trim()
    if (!query) throw new UsageError(usage)
    const results = findBooks(books, [query])
    if (format === 'json') return json({ total: books.length, notes, results })
    const { matches } = results[0]
    return withNotes(
      matches.map((m) => `${m.match}: ${line(m)}`).join('\n') ||
        `Not found in ${books.length} books.`,
    )
  }
  if (action === 'dupes') {
    const groups = duplicateBooks(books)
    if (format === 'json') return json({ total: books.length, notes, groups })
    return withNotes(
      groups
        .map(
          (g) =>
            `${g.title}${g.formats_differ ? '  (different formats)' : ''}\n` +
            g.books.map((b) => `    ${b.path}`).join('\n'),
        )
        .join('\n') || 'No duplicates.',
    )
  }
  if (action) throw new UsageError(usage)

  const formats: Record<string, number> = {}
  for (const b of books) formats[b.format] = (formats[b.format] || 0) + 1
  if (format === 'json') {
    return json({ folders, total: books.length, formats, notes })
  }
  if (!folders.length) return notes.join('\n')
  const counts = Object.entries(formats)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ')
  return withNotes(
    `${folders.join('\n')}\n${books.length} books${counts ? `: ${counts}` : ''}`,
  )
}

function triageText(
  queue: TriageQueue,
  goals: ReturnType<typeof readGoals>,
  format: Format,
): string {
  const missing = goals.filter((g) => g.note)
  const head = [
    goals.length
      ? `Goals: ${goals.map((g) => g.file).join(', ')}`
      : 'No goal files yet (xmark goals add <file.md>).',
    ...missing.map((g) => `  ${g.file}: ${g.note}`),
    `${queue.pending} untriaged ${queue.category}; showing ${queue.groups.length} group(s). ` +
      `Verdict tags: ${queue.tags.act} / ${queue.tags.ref} / ${queue.tags.skip}`,
  ].join('\n')
  if (!queue.groups.length) return `${head}\n\nNothing to triage.`
  const body = queue.groups.map((g, i) => {
    const notes = [
      g.saved_count > 1 ? `saved ${g.saved_count}×` : '',
      g.already ? `earlier verdict: ${g.already.tag}` : '',
      g.key.startsWith('tweet:') ? '' : g.key,
    ].filter(Boolean)
    const title = `[${i + 1}]${notes.length ? ' ' + notes.join(' · ') : ''}`
    const items =
      format === 'md' ? tweetsMarkdown(g.items) : tweetsText(g.items)
    return `${format === 'md' ? '## ' : ''}${title}\n${items}`
  })
  return [head, ...body].join('\n\n')
}

function reportCategories(category?: string) {
  if (!category) return undefined
  return category === 'all'
    ? ['bookmarks', 'likes', 'posts', 'replies', 'media']
    : [category]
}

/** The search index, or null (with a note) if it can't be built here. */
function tryIndex(ds: Dataset): XMarkIndex | null {
  try {
    return openIndex(ds)
  } catch (err) {
    process.stderr.write(
      `xmark: search index unavailable (${(err as Error).message}); scanning instead\n`,
    )
    return null
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const out = await run(argv)
    if (out !== null) process.stdout.write(out + '\n')
  } catch (err) {
    const e = err as Error & { code?: string }
    const usage =
      e instanceof UsageError ||
      e instanceof ProposalError ||
      e.code?.startsWith('ERR_PARSE_ARGS')
    process.stderr.write(`xmark: ${e.message}\n`)
    process.exitCode = usage ? 2 : 1
  }
}
