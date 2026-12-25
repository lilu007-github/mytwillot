import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { loadDataset, updateConfig } from './data'
import { createServer } from './mcp'
import { listProposals } from './proposals'
import { at, folder, storedTweet, writeMirror } from './fixture.test-helper'

/** Mirror folder of the last connect(). */
let mirror = ''

async function connect() {
  mirror = writeMirror([
    {
      ownerId: 'me',
      screenName: 'Me',
      tweets: [
        storedTweet({
          tweet_id: '1',
          full_text: 'Claude agents ' + 'x'.repeat(600),
          folder: 'AI',
          created_at: at('2026-03-01T00:00:00Z'),
          conversations: [{ full_text: 'part two' }],
        }),
        storedTweet({
          tweet_id: '2',
          full_text: 'unsorted gardening',
          created_at: at('2026-02-01T00:00:00Z'),
        }),
      ],
      folders: [folder('AI')],
      folderCounts: { AI: 1 },
    },
  ])
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await createServer(mirror).connect(serverSide)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(clientSide)
  return client
}

async function call(client: Client, name: string, args = {}) {
  const res: any = await client.callTool({ name, arguments: args })
  expect(res.isError).toBeFalsy()
  return JSON.parse(res.content[0].text)
}

describe('MCP server', () => {
  it('exposes read-only tools, one proposal tool, and prompts', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'find_books',
      'get_tweets',
      'list_folders',
      'list_tags',
      'mirror_info',
      'propose_changes',
      'query_sql',
      'search_tweets',
      'stats',
      'trends',
      'triage_queue',
    ])
    // Everything but propose_changes is read-only; that one only queues a
    // file for review and never destroys anything.
    expect(
      tools
        .filter((t) => !t.annotations?.readOnlyHint)
        .map((t) => [t.name, t.annotations?.destructiveHint]),
    ).toEqual([['propose_changes', false]])
    const { prompts } = await client.listPrompts()
    expect(prompts.map((p) => p.name).sort()).toEqual([
      'digest',
      'organize',
      'triage',
    ])
    const triage = await client.getPrompt({ name: 'triage', arguments: {} })
    expect(JSON.stringify(triage.messages)).toContain('propose_changes')
    expect(JSON.stringify(triage.messages)).toContain('find_books')
    const organize = await client.getPrompt({ name: 'organize', arguments: {} })
    expect(JSON.stringify(organize.messages)).toContain('unsorted=true')
  })

  it('serves the triage queue with clipped items and the verdict tags', async () => {
    const client = await connect()
    const q = await call(client, 'triage_queue', {})
    expect(q.goals).toEqual([])
    expect(q.tags).toEqual({ act: '马上用', ref: '参考', skip: '放过' })
    expect(q.pending).toBe(2)
    expect(q.groups.map((g: any) => g.items[0].id)).toEqual(['1', '2'])
    expect(q.groups[0].items[0].text.length).toBeLessThan(510)
    expect(q.groups[0].items[0].thread_length).toBe(1)
  })

  it('finds books in the configured folders', async () => {
    const client = await connect()
    const queries = ['Quiet Rivers', 'Loud Seas']
    const none = await call(client, 'find_books', { queries })
    expect(none).toMatchObject({ total: 0, results: [] })
    expect(none.notes[0]).toContain('xmark books add')

    const dir = mkdtempSync(join(tmpdir(), 'xmark-books-'))
    writeFileSync(join(dir, 'Quiet Rivers.epub'), '')
    updateConfig({ books: [dir] })
    try {
      const res = await call(client, 'find_books', { queries })
      expect(res).toMatchObject({ total: 1, notes: [] })
      expect(res.results).toEqual([
        {
          query: 'Quiet Rivers',
          matches: [
            {
              title: 'Quiet Rivers',
              author: null,
              format: 'epub',
              path: 'Quiet Rivers.epub',
              match: 'exact',
            },
          ],
        },
        { query: 'Loud Seas', matches: [] },
      ])
    } finally {
      updateConfig({ books: [] })
    }
  })

  it('searches with clipped text and returns full records on demand', async () => {
    const client = await connect()
    const hits = await call(client, 'search_tweets', { query: 'claude' })
    expect(hits).toMatchObject({ total: 1, returned: 1 })
    expect(hits.items[0]).toMatchObject({
      id: '1',
      folder: 'AI',
      thread_length: 1,
    })
    expect(hits.items[0].text.length).toBeLessThan(520)

    const unsorted = await call(client, 'search_tweets', { unsorted: true })
    expect(unsorted.items.map((t: any) => t.id)).toEqual(['2'])

    const [full] = await call(client, 'get_tweets', {
      ids: ['https://x.com/ada/status/1'],
    })
    expect(full.thread).toEqual(['part two'])
    expect(full.text.length).toBeGreaterThan(600)
  })

  it('serves folders, stats, trends and mirror info', async () => {
    const client = await connect()
    expect(await call(client, 'list_folders')).toEqual([
      { name: 'AI', path: 'AI', parent: null, count: 1 },
    ])
    expect((await call(client, 'stats')).total).toBe(2)
    expect(
      (await call(client, 'trends', { period: 'month' })).buckets,
    ).toHaveLength(2)
    expect((await call(client, 'mirror_info')).active_account.screen_name).toBe(
      'Me',
    )
  })

  it('answers read-only SQL with the schema in its description', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    expect(tools.find((t) => t.name === 'query_sql')!.description).toContain(
      'tweets_fts',
    )
    const res = await call(client, 'query_sql', {
      sql: 'SELECT id, length(text) AS len FROM tweets ORDER BY id',
      max_rows: 1,
    })
    expect(res).toMatchObject({
      columns: ['id', 'len'],
      rows: [{ id: '1', len: 614 }],
      truncated: true,
      returned: 1,
    })
    const full = await call(client, 'query_sql', {
      sql: "SELECT text FROM tweets WHERE id = '1'",
    })
    expect(full.rows[0].text.length).toBe(614)

    const write: any = await client.callTool({
      name: 'query_sql',
      arguments: { sql: 'DELETE FROM tweets' },
    })
    expect(write.isError).toBe(true)
  })

  it('queues proposals for review and lists them in mirror_info', async () => {
    const client = await connect()
    const res = await call(client, 'propose_changes', {
      title: 'Sort gardening',
      changes: [
        { id: '2', folder: 'Life/Garden', add_tags: ['garden'], reason: 'x' },
      ],
    })
    expect(res).toMatchObject({
      changes: 1,
      new_folders: [
        { name: 'Life', parent: null },
        { name: 'Garden', parent: 'Life' },
      ],
    })
    const info = await call(client, 'mirror_info')
    expect(info.pending_proposals).toEqual([
      { id: res.id, title: 'Sort gardening', changes: 1 },
    ])

    const unsure = await call(client, 'propose_changes', {
      title: 'Close call',
      changes: [{ id: '2', folder: 'Garden', unsure: true, reason: 'or Life' }],
    })
    expect(unsure.unsure).toBe(1)
    const saved = listProposals(loadDataset(mirror)).find(
      (p) => p.proposal?.id === unsure.id,
    )
    expect(saved?.proposal?.changes[0].unsure).toBe(true)

    const bad: any = await client.callTool({
      name: 'propose_changes',
      arguments: { title: 't', changes: [{ id: 'nope', add_tags: ['x'] }] },
    })
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toMatch(/tweet nope is not in the mirror/)
  })

  it('reports bad input as a tool error, not a crash', async () => {
    const client = await connect()
    const res: any = await client.callTool({
      name: 'search_tweets',
      arguments: { since: 'yesterday-ish' },
    })
    expect(res.isError).toBe(true)
    expect(res.content[0].text).toMatch(/Bad date/)
  })
})
