import { describe, it, expect } from 'vitest'

import {
  buildProposal,
  countUnsure,
  newProposalId,
  parseProposal,
  planProposal,
  proposalPath,
  ProposalError,
  requiredForSelection,
  type PlanRecord,
} from './agent-proposals'

const NOW = new Date('2026-12-09T10:15:00.123Z')

const ctx = (bookmarked: Record<string, boolean>) => ({
  ownerId: 'me',
  folders: [
    { name: 'AI', parent: null },
    { name: 'Rust', parent: null },
  ],
  tweets: new Map(
    Object.entries(bookmarked).map(([id, b]) => [id, { bookmarked: b }]),
  ),
  now: NOW,
  rand: 0.5,
})

function problems(fn: () => unknown): string[] {
  try {
    fn()
  } catch (err) {
    if (err instanceof ProposalError) return err.problems
    throw err
  }
  throw new Error('expected a ProposalError')
}

describe('ids and paths', () => {
  it('makes sortable filename-safe ids', () => {
    expect(newProposalId(NOW, 0.5)).toBe('20261209-101500-i000')
    expect(proposalPath('me', 'x')).toBe('accounts/me/proposals/x.json')
  })
})

describe('buildProposal', () => {
  it('resolves folder paths and creates missing folders, ancestors first', () => {
    const p = buildProposal(
      {
        title: ' Organize ',
        folders: [{ name: 'Agents', parent: 'AI' }],
        changes: [
          { id: '1', folder: 'AI/LLM/RAG', reason: 'retrieval' },
          { id: '2', folder: 'Agents', add_tags: ['mcp', 'mcp', ' tools '] },
          { id: '3', remove_tags: ['old'] },
        ],
      },
      ctx({ '1': true, '2': true, '3': false }),
    )
    expect(p).toMatchObject({
      schema: 1,
      id: '20261209-101500-i000',
      owner_id: 'me',
      title: 'Organize',
      created_at: NOW.toISOString(),
    })
    expect(p.folders).toEqual([
      { name: 'Agents', parent: 'AI' },
      { name: 'LLM', parent: 'AI' },
      { name: 'RAG', parent: 'LLM' },
    ])
    expect(p.changes).toEqual([
      { id: '1', folder: 'RAG', reason: 'retrieval' },
      { id: '2', folder: 'Agents', add_tags: ['mcp', 'tools'] },
      { id: '3', remove_tags: ['old'] },
    ])
  })

  it('creates a missing explicit parent too', () => {
    const p = buildProposal(
      {
        title: 't',
        folders: [{ name: 'Infra', parent: 'Eng' }],
        changes: [{ id: '1', folder: 'Infra' }],
      },
      ctx({ '1': true }),
    )
    expect(p.folders).toEqual([
      { name: 'Eng', parent: null },
      { name: 'Infra', parent: 'Eng' },
    ])
  })

  it('rejects a path that puts an existing name under another parent', () => {
    const ids = ['1', '2', '3', '4', '5', '6']
    const changes = [
      // created by this proposal, then reused under a different parent
      { id: '1', folder: 'AI/Learn' },
      { id: '2', folder: 'Eng/Learn' },
      // existing top-level folder placed under a parent
      ...['3', '4', '5', '6'].map((id) => ({ id, folder: 'Eng/Rust' })),
    ]
    expect(
      problems(() =>
        buildProposal(
          { title: 't', changes },
          ctx(Object.fromEntries(ids.map((id) => [id, true]))),
        ),
      ),
    ).toEqual([
      'changes[1]: folder "Eng/Learn" conflicts with existing "AI/Learn"; folder names must be unique, so use "AI/Learn" or a different name',
      'changes[2], changes[3], changes[4] and 1 more: folder "Eng/Rust" conflicts with existing "Rust"; folder names must be unique, so use "Rust" or a different name',
    ])
    expect(
      problems(() =>
        buildProposal(
          {
            title: 't',
            folders: [{ name: 'Rust', parent: 'AI' }],
            changes: [{ id: '1', folder: 'Rust' }],
          },
          ctx({ '1': true }),
        ),
      ),
    ).toEqual([
      'folders[0]: folder "AI/Rust" conflicts with existing "Rust"; folder names must be unique, so use "Rust" or a different name',
    ])
  })

  it('still resolves a bare name or the matching path to the existing folder', () => {
    const p = buildProposal(
      {
        title: 't',
        folders: [{ name: 'Rust', parent: null }],
        changes: [
          { id: '1', folder: 'Rust' },
          { id: '2', folder: 'AI/Agents' },
          { id: '3', folder: 'AI/Agents' },
          { id: '4', folder: 'Agents' },
        ],
      },
      ctx({ '1': true, '2': true, '3': true, '4': true }),
    )
    expect(p.folders).toEqual([{ name: 'Agents', parent: 'AI' }])
    expect(p.changes.map((c) => c.folder)).toEqual([
      'Rust',
      'Agents',
      'Agents',
      'Agents',
    ])
  })

  it('rejects unknown tweets and folder moves on non-bookmarks', () => {
    expect(
      problems(() =>
        buildProposal(
          {
            title: 't',
            changes: [
              { id: 'nope', add_tags: ['x'] },
              { id: 'liked', folder: 'AI' },
            ],
          },
          ctx({ liked: false }),
        ),
      ),
    ).toEqual([
      'changes[0]: tweet nope is not in the mirror',
      'changes[1]: tweet liked is not a bookmark; folders only apply to bookmarks',
    ])
  })
})

describe('parseProposal', () => {
  const valid = {
    schema: 1,
    id: 'p1',
    owner_id: 'me',
    title: 'T',
    changes: [{ id: '1', add_tags: ['a'] }],
  }

  it('accepts a minimal proposal', () => {
    expect(parseProposal(valid)).toMatchObject({ folders: [], title: 'T' })
  })

  it('refuses newer schemas and unsafe ids', () => {
    expect(problems(() => parseProposal({ ...valid, schema: 2 }))[0]).toMatch(
      /Unsupported proposal schema 2/,
    )
    expect(problems(() => parseProposal({ ...valid, id: '../x' }))).toEqual([
      'id must be 1-80 letters, digits, "_", "-" or "."',
    ])
  })

  it('reports every bad change', () => {
    expect(
      problems(() =>
        parseProposal({
          ...valid,
          changes: [
            { id: '1' },
            { id: '2', folder: 'x'.repeat(51) },
            { id: '3', add_tags: 'a' },
            { id: '3', add_tags: ['b'] },
            {},
          ],
        }),
      ),
    ).toEqual([
      'changes[0]: nothing to change (set folder or tags)',
      `changes[1]: Folder name "${'x'.repeat(51)}" is longer than 50 characters`,
      'changes[2].add_tags: must be an array of tag names',
      'changes[3]: tweet 3 appears more than once',
      'changes[4]: id (tweet id) is required',
    ])
  })
})

describe('planProposal', () => {
  const records: PlanRecord[] = [
    {
      key: 'me_1',
      tweet_id: '1',
      category: 'bookmarks',
      folder: null,
      tags: ['old'],
      text: 'one',
      screen_name: 'a',
    },
    {
      key: 'likes_me_1',
      tweet_id: '1',
      category: 'likes',
      tags: [],
      text: 'one',
      screen_name: 'a',
    },
    {
      key: 'me_2',
      tweet_id: '2',
      category: 'bookmarks',
      folder: 'AI',
      tags: ['mcp'],
      text: 'two',
      screen_name: 'b',
    },
    {
      key: 'likes_me_3',
      tweet_id: '3',
      category: 'likes',
      text: 'three',
      screen_name: 'c',
    },
  ]
  const proposal = parseProposal({
    schema: 1,
    id: 'p',
    owner_id: 'me',
    title: 'T',
    folders: [
      { name: 'AI', parent: null },
      { name: 'LLM', parent: 'AI' },
      { name: 'RAG', parent: 'LLM' },
    ],
    changes: [
      { id: '1', folder: 'RAG', add_tags: ['rag'], remove_tags: ['old'] },
      { id: '2', folder: 'AI', add_tags: ['mcp'] },
      { id: '3', folder: 'LLM' },
      { id: 'gone', add_tags: ['x'] },
    ],
  })
  const plan = planProposal(proposal, records, ['AI'])

  it('diffs each change against every stored copy', () => {
    expect(plan.folders.map((f) => f.name)).toEqual(['LLM', 'RAG'])
    expect(plan.items[0]).toMatchObject({
      folder: { key: 'me_1', from: null, to: 'RAG' },
      tags: [
        { key: 'me_1', before: ['old'], after: ['rag'] },
        { key: 'likes_me_1', before: [], after: ['rag'] },
      ],
      noop: false,
      text: 'one',
    })
    expect(plan.items[1]).toMatchObject({ noop: true, tags: [] })
    expect(plan.items[2].problem).toMatch(/Not a bookmark/)
    expect(plan.items[3].problem).toMatch(/no longer in your data/)
  })

  it('creates only the folders and tags the selection needs', () => {
    expect(requiredForSelection(plan, new Set([0, 1, 2, 3]), [])).toEqual({
      folders: [
        { name: 'LLM', parent: 'AI' },
        { name: 'RAG', parent: 'LLM' },
      ],
      tags: ['rag'],
    })
    expect(requiredForSelection(plan, new Set([1, 2]), [])).toEqual({
      folders: [],
      tags: [],
    })
    expect(requiredForSelection(plan, new Set([0]), ['rag']).tags).toEqual([])
  })
})

describe('unsure changes', () => {
  const input = (change: object) => ({
    title: 'T',
    changes: [{ id: '1', folder: 'AI', ...change }],
  })

  it('keeps the mark through build, parse and plan', () => {
    const p = buildProposal(
      input({ unsure: true, reason: 'or Rust' }),
      ctx({ '1': true }),
    )
    expect(p.schema).toBe(1)
    expect(countUnsure(p)).toBe(1)
    const read = parseProposal(JSON.parse(JSON.stringify(p)))
    expect(read.changes[0].unsure).toBe(true)
    expect(planProposal(read, [], ['AI']).items[0].unsure).toBe(true)
  })

  it('stores nothing for false or other values', () => {
    for (const unsure of [false, undefined, 'yes', 1]) {
      const p = buildProposal(
        input({ unsure, reason: 'r' }) as any,
        ctx({ '1': true }),
      )
      expect('unsure' in p.changes[0]).toBe(false)
    }
  })

  it('needs a reason when submitting, not when reading', () => {
    expect(
      problems(() =>
        buildProposal(
          input({ unsure: true, reason: ' ' }) as any,
          ctx({ '1': true }),
        ),
      ),
    ).toEqual([expect.stringMatching(/changes\[0\]: unsure needs a reason/)])
    const read = parseProposal({
      ...input({ unsure: true }),
      schema: 1,
      id: 'x',
      owner_id: 'me',
    })
    expect(read.changes[0].unsure).toBe(true)
  })
})
