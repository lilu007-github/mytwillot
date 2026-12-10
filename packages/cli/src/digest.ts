/**
 * Periodic reading report and AI digest.
 *
 * `buildReport` is deterministic: what was saved in a window (default the
 * last 7 days), top terms/authors/folders, and terms rising against the
 * previous windows of the same length. `runDigest` hands that report to
 * `claude -p` (no tools, nothing but the report as input) for a written
 * digest, and `scheduleDigest` sets it up to run weekly via launchd.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

import type { AgentTweet } from 'utils/agent-mirror'

import { UsageError, type Dataset } from './data'
import { dedupe, parseDate } from './query'
import { hashtags, tokenize, type Count, type RisingTerm } from './trends'

export interface ReportOptions {
  /** Window start: 7d, 2w, 1m, YYYY-MM-DD... Default 7d. */
  since?: string
  /** Categories to include; default bookmarks + likes (what you read). */
  categories?: string[]
  /** Earlier windows of the same length to compare against. Default 8. */
  history?: number
  top?: number
  now?: Date
}

export interface Report {
  start: string
  end: string
  items: AgentTweet[]
  counts: Record<string, number>
  top_terms: Count[]
  top_hashtags: Count[]
  top_authors: Count[]
  top_folders: Count[]
  rising: RisingTerm[]
  markdown: string
}

function top(counts: Map<string, number>, n: number): Count[] {
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([key, count]) => ({ key, count }))
}

function bump(map: Map<string, number>, key: string | null | undefined) {
  if (key) map.set(key, (map.get(key) || 0) + 1)
}

const fullText = (t: AgentTweet) =>
  [t.text, ...t.thread, t.quoted?.text || ''].join('\n')

const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > n ? flat.slice(0, n - 1) + '…' : flat
}

export function buildReport(ds: Dataset, opts: ReportOptions = {}): Report {
  const now = (opts.now || new Date()).getTime()
  const startMs = parseDate(opts.since || '7d', false, now)
  if (!(startMs < now)) throw new UsageError('--since must be in the past')
  const span = now - startMs
  const history = opts.history ?? 8
  const n = opts.top ?? 15
  const categories = opts.categories || ['bookmarks', 'likes']
  const pool = dedupe(ds.tweets).filter((t) => categories.includes(t.category))

  const at = (t: AgentTweet) => Date.parse(t.created_at)
  const items = pool
    .filter((t) => at(t) >= startMs && at(t) <= now)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))

  const terms = new Map<string, number>()
  const tags = new Map<string, number>()
  const authors = new Map<string, number>()
  const folders = new Map<string, number>()
  const counts: Record<string, number> = {}
  for (const t of items) {
    const text = fullText(t)
    new Set(tokenize(text)).forEach((w) => bump(terms, w))
    new Set(hashtags(text)).forEach((h) => bump(tags, h))
    bump(authors, t.author.screen_name)
    bump(folders, t.folder || '(unsorted)')
    counts[t.category] = (counts[t.category] || 0) + 1
  }

  // Baseline: average document frequency per earlier window, over the
  // windows that have any data (a new mirror shouldn't make everything rise).
  const earlier = new Map<string, number>()
  let windowsWithData = 0
  for (let i = 1; i <= history; i++) {
    const end = startMs - (i - 1) * span
    const begin = end - span
    const inWindow = pool.filter((t) => at(t) >= begin && at(t) < end)
    if (!inWindow.length) continue
    windowsWithData++
    for (const t of inWindow) {
      new Set(tokenize(fullText(t))).forEach((w) => bump(earlier, w))
    }
  }
  const rising: RisingTerm[] = []
  if (windowsWithData) {
    for (const [term, recent] of terms) {
      if (recent < 3) continue
      const baseline = (earlier.get(term) || 0) / windowsWithData
      const growth = (recent + 1) / (baseline + 1)
      if (growth >= 2) {
        rising.push({
          term,
          recent,
          baseline: Math.round(baseline * 100) / 100,
          growth: Math.round(growth * 100) / 100,
        })
      }
    }
    rising.sort((a, b) => b.growth - a.growth || b.recent - a.recent)
  }

  const report = {
    start: new Date(startMs).toISOString(),
    end: new Date(now).toISOString(),
    items,
    counts,
    top_terms: top(terms, n),
    top_hashtags: top(tags, n),
    top_authors: top(authors, n),
    top_folders: top(folders, n),
    rising: rising.slice(0, n),
  }
  return { ...report, markdown: reportMarkdown(ds, report, windowsWithData) }
}

function reportMarkdown(
  ds: Dataset,
  r: Omit<Report, 'markdown'>,
  windowsWithData: number,
) {
  const list = (rows: Count[], prefix = '') =>
    rows.map((c) => `${prefix}${c.key} (${c.count})`).join(', ') || '—'
  const lines = [
    `# Reading report: ${r.start.slice(0, 10)} → ${r.end.slice(0, 10)}`,
    '',
    `Account @${ds.account.screen_name || ds.account.owner_id}, mirror refreshed ${ds.account.exported_at}.`,
    `Items: ${r.items.length}` +
      (r.items.length
        ? ` (${Object.entries(r.counts)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')})`
        : ''),
    '',
    '## Signals',
    '',
    `- Top terms: ${list(r.top_terms)}`,
    `- Hashtags: ${list(r.top_hashtags)}`,
    `- Authors: ${list(r.top_authors, '@')}`,
    `- Folders: ${list(r.top_folders)}`,
    `- Rising vs the previous ${windowsWithData} period(s): ` +
      (r.rising.length
        ? r.rising
            .map((x) => `${x.term} (${x.recent}, ×${x.growth})`)
            .join(', ')
        : '—'),
    '',
    '## Items',
    '',
  ]
  for (const t of r.items) {
    const meta = [t.category, t.folder, ...t.tags.map((x) => `#${x}`)]
      .filter(Boolean)
      .join(' · ')
    lines.push(
      `- **@${t.author.screen_name}** ${t.created_at.slice(0, 10)} [${meta}] ${t.url}`,
      `  ${clip(t.text, 400)}` +
        (t.thread.length ? ` (+${t.thread.length} in thread)` : ''),
    )
    if (t.quoted)
      lines.push(`  ↳ @${t.quoted.author}: ${clip(t.quoted.text, 200)}`)
    if (t.ai_summary) lines.push(`  ✦ ${t.ai_summary}`)
  }
  if (!r.items.length) lines.push('Nothing saved in this period.')
  return lines.join('\n') + '\n'
}

export const DIGEST_PROMPT = `下面是我最近在 X 上收藏和点赞的内容，以及按词频算出的话题信号。请据此写一份中文阅读周报（Markdown，以一级标题开头）：

1. **本期主题**：把内容归成 3–6 个主题。每个主题写 2–4 条要点，讲清楚观点或信息本身，并附上原帖链接。
2. **新动向**：结合"上升词"和作者、话题的变化，指出哪些方向在升温，可能意味着什么。
3. **值得深读**：挑 3 条最值得细读的，各用一句话说明理由。

只依据下面提供的内容，不要编造链接或事实；内容很少时就简短地写。`

export interface DigestOptions extends ReportOptions {
  /** Folder to write `twillot-digest-YYYY-MM-DD.md` into; else stdout. */
  out?: string
  /** Skip the AI step and write the plain report. */
  noLlm?: boolean
  claude?: string
  model?: string
  prompt?: string
}

/** Find the `claude` executable on PATH (null if missing). */
export function findClaude(pathEnv = process.env.PATH || ''): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (dir && existsSync(join(dir, 'claude'))) return join(dir, 'claude')
  }
  return null
}

export function claudeArgs(model?: string) {
  // Print mode, no tools, no MCP servers, nothing saved: the report on stdin
  // is the only input.
  return [
    '-p',
    '--output-format',
    'text',
    '--tools',
    '',
    '--strict-mcp-config',
    '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ]
}

function askClaude(
  bin: string,
  args: string[],
  input: string,
  timeoutMs = 10 * 60_000,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`claude timed out after ${timeoutMs / 60_000} min`))
    }, timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && out.trim()) resolvePromise(out.trim())
      else
        reject(new Error(`claude exited ${code}: ${err.trim() || out.trim()}`))
    })
    child.stdin.end(input)
  })
}

export async function runDigest(
  ds: Dataset,
  opts: DigestOptions = {},
): Promise<{ text: string; file: string | null; llm: boolean; note?: string }> {
  const report = buildReport(ds, opts)
  let text = report.markdown
  let llm = false
  let note: string | undefined

  if (!opts.noLlm && report.items.length) {
    const bin = opts.claude || findClaude()
    if (!bin) {
      note = 'claude not found on PATH; wrote the plain report instead'
    } else {
      try {
        const digest = await askClaude(
          bin,
          claudeArgs(opts.model),
          `${opts.prompt || DIGEST_PROMPT}\n\n---\n\n${report.markdown}`,
        )
        text = `${digest}\n\n---\n\n<details><summary>Source report</summary>\n\n${report.markdown}\n</details>\n`
        llm = true
      } catch (err) {
        note = `AI digest failed (${(err as Error).message}); wrote the plain report instead`
      }
    }
  }

  let file: string | null = null
  if (opts.out) {
    const dir = resolve(opts.out)
    mkdirSync(dir, { recursive: true })
    file = join(dir, `twillot-digest-${report.end.slice(0, 10)}.md`)
    writeFileSync(file, text)
  }
  return { text, file, llm, note }
}

// ---------------------------------------------------------------------------
// Weekly schedule (macOS launchd; elsewhere a cron line to paste)
// ---------------------------------------------------------------------------

export const LAUNCHD_LABEL = 'com.twillot.digest'

export interface ScheduleOptions {
  /** Absolute path of this CLI (dist/twillot.mjs). */
  script: string
  node: string
  dataDir: string
  out: string
  /** 0 = Sunday ... 6 = Saturday. Default 1 (Monday). */
  weekday?: number
  hour?: number
  claude?: string | null
  account?: string
  extraArgs?: string[]
}

function programArgs(o: ScheduleOptions) {
  return [
    o.node,
    o.script,
    'digest',
    '--data',
    o.dataDir,
    '--out',
    o.out,
    ...(o.account ? ['--account', o.account] : []),
    ...(o.extraArgs || []),
  ]
}

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function launchdPlist(o: ScheduleOptions, logFile: string) {
  // launchd starts jobs with a bare PATH; include node's and claude's dirs.
  const path = [
    ...new Set([
      dirname(o.node),
      ...(o.claude ? [dirname(o.claude)] : []),
      '/usr/local/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
      '/bin',
    ]),
  ].join(':')
  const args = programArgs(o)
    .map((a) => `    <string>${xml(a)}</string>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(path)}</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key>
    <integer>${o.weekday ?? 1}</integer>
    <key>Hour</key>
    <integer>${o.hour ?? 9}</integer>
    <key>Minute</key>
    <integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${xml(logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logFile)}</string>
</dict>
</plist>
`
}

export function cronLine(o: ScheduleOptions) {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  return `0 ${o.hour ?? 9} * * ${o.weekday ?? 1} ${programArgs(o).map(q).join(' ')}`
}

export function plistPath() {
  return join(homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
}

/** Install (or with remove=true, uninstall) the weekly job. */
export function scheduleDigest(
  o: ScheduleOptions | null,
  remove = false,
): string {
  if (process.platform !== 'darwin') {
    if (remove) return 'Remove the twillot digest line from `crontab -e`.'
    return `Add this line with \`crontab -e\`:\n\n${cronLine(o!)}`
  }
  const plist = plistPath()
  const domain = `gui/${process.getuid?.() ?? 501}`
  spawnSync('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`])
  if (remove) {
    rmSync(plist, { force: true })
    return `Removed the weekly digest (${plist}).`
  }
  const log = join(homedir(), 'Library', 'Logs', 'twillot-digest.log')
  mkdirSync(dirname(plist), { recursive: true })
  writeFileSync(plist, launchdPlist(o!, log))
  const res = spawnSync('launchctl', ['bootstrap', domain, plist], {
    encoding: 'utf8',
  })
  if (res.status !== 0) {
    throw new Error(
      `launchctl bootstrap failed: ${(res.stderr || '').trim()} (plist: ${plist})`,
    )
  }
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return [
    `Weekly digest scheduled: ${days[o!.weekday ?? 1]} ${String(o!.hour ?? 9).padStart(2, '0')}:00 → ${o!.out}`,
    `Job: ${plist}`,
    `Log: ${log}`,
    `Run it now: launchctl kickstart ${domain}/${LAUNCHD_LABEL}`,
  ].join('\n')
}
