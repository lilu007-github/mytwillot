import { describe, it, expect } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadDataset } from './data'
import {
  buildReport,
  claudeArgs,
  cronLine,
  DIGEST_PROMPT,
  launchdPlist,
  runDigest,
} from './digest'
import { at, folder, storedTweet, writeMirror } from './fixture.test-helper'

const NOW = new Date('2026-03-15T12:00:00Z')

function mirror() {
  const tweets = [
    // This week: "mcp" three times (rising), once in an earlier week.
    ...[1, 2, 3].map((d) =>
      storedTweet({
        full_text: `MCP servers for agents, day ${d}`,
        created_at: at(`2026-03-1${d}T00:00:00Z`),
        folder: 'AI',
        screen_name: 'simonw',
      }),
    ),
    storedTweet({
      full_text: 'My own post about MCP',
      category_name: 'posts',
      created_at: at('2026-03-14T00:00:00Z'),
    }),
    storedTweet({
      full_text: 'liked: gardening agents',
      category_name: 'likes',
      created_at: at('2026-03-10T00:00:00Z'),
    }),
    // Earlier windows.
    storedTweet({
      full_text: 'MCP first look; agents everywhere',
      created_at: at('2026-02-20T00:00:00Z'),
    }),
    storedTweet({
      full_text: 'agents agents',
      created_at: at('2026-02-01T00:00:00Z'),
    }),
  ]
  return writeMirror([
    {
      ownerId: 'me',
      screenName: 'Me',
      tweets,
      folders: [folder('AI')],
      folderCounts: { AI: 3 },
    },
  ])
}

function fakeClaude(script: string) {
  const dir = mkdtempSync(join(tmpdir(), 'twillot-claude-'))
  const bin = join(dir, 'claude')
  writeFileSync(bin, `#!/bin/sh\n${script}\n`)
  chmodSync(bin, 0o755)
  return { bin, dir }
}

describe('buildReport', () => {
  it('covers bookmarks + likes in the window and finds rising terms', () => {
    const r = buildReport(loadDataset(mirror()), { now: NOW })
    expect(r.start.slice(0, 10)).toBe('2026-03-08')
    expect(r.items.map((t) => t.text)).toEqual([
      'MCP servers for agents, day 3',
      'MCP servers for agents, day 2',
      'MCP servers for agents, day 1',
      'liked: gardening agents',
    ])
    expect(r.counts).toEqual({ bookmarks: 3, likes: 1 })
    expect(r.top_terms[0]).toEqual({ key: 'agents', count: 4 })
    expect(r.top_authors[0]).toEqual({ key: 'simonw', count: 3 })
    // Two earlier weeks have data (Feb 20, Feb 1): mcp averaged 0.5 per
    // week before, agents 1. Growth = (recent + 1) / (baseline + 1).
    expect(r.rising).toEqual([
      { term: 'servers', recent: 3, baseline: 0, growth: 4 },
      { term: 'day', recent: 3, baseline: 0, growth: 4 },
      { term: 'mcp', recent: 3, baseline: 0.5, growth: 2.67 },
      { term: 'agents', recent: 4, baseline: 1, growth: 2.5 },
    ])
    expect(r.markdown).toContain('# Reading report: 2026-03-08 → 2026-03-15')
    expect(r.markdown).toContain('mcp (3, ×2.67)')
    expect(r.markdown).toContain('[bookmarks · AI]')
  })

  it('can include every category and says when nothing was saved', () => {
    const ds = loadDataset(mirror())
    expect(
      buildReport(ds, { now: NOW, categories: ['posts'] }).items,
    ).toHaveLength(1)
    const empty = buildReport(ds, { now: new Date('2030-01-01T00:00:00Z') })
    expect(empty.items).toEqual([])
    expect(empty.markdown).toContain('Nothing saved in this period.')
  })
})

describe('runDigest', () => {
  it('pipes the report to claude -p with no tools and saves the result', async () => {
    const { bin, dir } = fakeClaude(
      `printf '%s\\n' "$@" > "$(dirname "$0")/args"; cat > "$(dirname "$0")/stdin"; echo "# 周报"`,
    )
    const out = join(dir, 'digests')
    const res = await runDigest(loadDataset(mirror()), {
      now: NOW,
      out,
      claude: bin,
      model: 'sonnet',
    })
    expect(res).toMatchObject({ llm: true, note: undefined })
    expect(res.file).toBe(join(out, 'twillot-digest-2026-03-15.md'))
    const saved = readFileSync(res.file!, 'utf8')
    expect(saved.startsWith('# 周报\n\n---\n\n<details>')).toBe(true)
    expect(saved).toContain('# Reading report')

    expect(readFileSync(join(dir, 'args'), 'utf8')).toBe(
      claudeArgs('sonnet').join('\n') + '\n',
    )
    expect(claudeArgs()).toContain('--strict-mcp-config')
    const stdin = readFileSync(join(dir, 'stdin'), 'utf8')
    expect(stdin.startsWith(DIGEST_PROMPT)).toBe(true)
    expect(stdin).toContain('MCP servers for agents, day 3')
  })

  it('falls back to the plain report when claude fails or is missing', async () => {
    const { bin } = fakeClaude('echo "rate limited" >&2; exit 3')
    const ds = loadDataset(mirror())
    const failed = await runDigest(ds, { now: NOW, claude: bin })
    expect(failed.llm).toBe(false)
    expect(failed.note).toMatch(/claude exited 3: rate limited/)
    expect(failed.text).toContain('# Reading report')
    expect(failed.file).toBeNull()

    const plain = await runDigest(ds, { now: NOW, noLlm: true, claude: bin })
    expect(plain).toMatchObject({ llm: false, note: undefined })
  })
})

describe('schedule files', () => {
  const opts = {
    script: '/repo/packages/cli/dist/twillot.mjs',
    node: '/opt/node/bin/node',
    dataDir: '/Users/a/twillot-mirror',
    out: '/Users/a/Vault/Digests & Notes',
    claude: '/Users/a/.local/bin/claude',
    weekday: 0,
    hour: 8,
    extraArgs: ['--since', '7d'],
  }

  it('writes a launchd job with PATH for node and claude', () => {
    const plist = launchdPlist(opts, '/Users/a/Library/Logs/x.log')
    expect(plist).toContain('<string>com.twillot.digest</string>')
    expect(plist).toContain('<string>digest</string>')
    expect(plist).toContain(
      '<string>/Users/a/Vault/Digests &amp; Notes</string>',
    )
    expect(plist).toMatch(/<key>Weekday<\/key>\s*<integer>0<\/integer>/)
    expect(plist).toMatch(/<key>Hour<\/key>\s*<integer>8<\/integer>/)
    expect(plist).toContain('<string>/opt/node/bin:/Users/a/.local/bin:')
  })

  it('prints a quoted cron line elsewhere', () => {
    expect(cronLine(opts)).toBe(
      "0 8 * * 0 '/opt/node/bin/node' '/repo/packages/cli/dist/twillot.mjs' 'digest' '--data' '/Users/a/twillot-mirror' '--out' '/Users/a/Vault/Digests & Notes' '--since' '7d'",
    )
  })
})
