import { beforeEach, describe, it, expect } from 'vitest'

import { makePost, putRaw, resetEnv } from 'utils/test-utils'
import { TWEETS_TABLE_NAME_V2 } from 'utils/db/index'
import { createFolder, getFoldersByScope } from 'utils/db/folders'
import { getTags } from 'utils/db/tags'
import { iterate } from 'utils/db/tweets'
import { buildProposal, proposalPath } from 'utils/agent-proposals'

import {
  applyPlan,
  listPendingProposals,
  loadPlan,
  removeProposal,
} from './agent-proposals'

const OWNER = '111'

const record = async (key: string) => (await iterate((r) => r.id === key))[0]

/** Directory handle over a path → content map (only what proposals use). */
function fakeDir(files: Map<string, string>) {
  const dir = (prefix: string): any => ({
    kind: 'directory',
    async getDirectoryHandle(child: string) {
      const p = `${prefix}${child}/`
      if (![...files.keys()].some((k) => k.startsWith(p))) {
        throw Object.assign(new Error('missing'), { name: 'NotFoundError' })
      }
      return dir(p)
    },
    async *entries() {
      const names = new Set<string>()
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        if (!rest.includes('/')) names.add(rest)
      }
      for (const name of names) {
        yield [
          name,
          {
            kind: 'file',
            async getFile() {
              return { text: async () => files.get(prefix + name)! }
            },
          },
        ]
      }
    },
    async removeEntry(name: string) {
      if (!files.delete(prefix + name)) {
        throw Object.assign(new Error('missing'), { name: 'NotFoundError' })
      }
    },
  })
  return dir('')
}

function queue(files: Map<string, string>, input: any, now: Date) {
  const proposal = buildProposal(input, {
    ownerId: OWNER,
    folders: [{ name: 'AI', parent: null }],
    tweets: new Map([
      ['1', { bookmarked: true }],
      ['2', { bookmarked: true }],
      ['3', { bookmarked: false }],
    ]),
    now,
  })
  files.set(proposalPath(OWNER, proposal.id), JSON.stringify(proposal))
  return proposal
}

beforeEach(async () => {
  await resetEnv(OWNER)
  await putRaw(TWEETS_TABLE_NAME_V2, [
    makePost(OWNER, '1', { tags: ['old'] }),
    makePost(OWNER, '2', { folder: 'AI' }),
    makePost(OWNER, '3', { id: `likes_${OWNER}_3`, category_name: 'likes' }),
  ])
  await createFolder('AI', 'bookmark')
})

describe('agent proposals in the extension', () => {
  it('lists pending proposals oldest first, flagging broken files', async () => {
    const files = new Map<string, string>()
    expect(await listPendingProposals(fakeDir(files))).toEqual([])

    const later = queue(
      files,
      { title: 'B', changes: [{ id: '1', add_tags: ['x'] }] },
      new Date('2026-12-02T00:00:00Z'),
    )
    const earlier = queue(
      files,
      { title: 'A', changes: [{ id: '2', add_tags: ['y'] }] },
      new Date('2026-12-01T00:00:00Z'),
    )
    files.set(`accounts/${OWNER}/proposals/zz.json`, '{nope')
    files.set(`accounts/${OWNER}/proposals/x.json.123.tmp`, '{}')
    files.set(
      `accounts/${OWNER}/proposals/other.json`,
      JSON.stringify({ ...earlier, id: 'other', owner_id: '999' }),
    )

    const pending = await listPendingProposals(fakeDir(files))
    expect(pending.map((p) => [p.name, p.proposal?.title, !!p.error])).toEqual([
      [`${earlier.id}.json`, 'A', false],
      [`${later.id}.json`, 'B', false],
      ['other.json', undefined, true],
      ['zz.json', undefined, true],
    ])

    await removeProposal(fakeDir(files), `${earlier.id}.json`)
    await removeProposal(fakeDir(files), 'already-gone.json')
    expect(
      (await listPendingProposals(fakeDir(files))).map((p) => p.name),
    ).not.toContain(`${earlier.id}.json`)
  })

  it('applies only the selected changes, creating folders and tags', async () => {
    const files = new Map<string, string>()
    const proposal = queue(
      files,
      {
        title: 'Organize',
        changes: [
          {
            id: '1',
            folder: 'AI/LLM',
            add_tags: ['rag'],
            remove_tags: ['old'],
          },
          { id: '2', folder: 'Life/Garden' },
          { id: '3', add_tags: ['liked'] },
        ],
      },
      new Date('2026-12-01T00:00:00Z'),
    )

    const plan = await loadPlan(proposal)
    expect(plan.items.map((i) => [i.folder?.to, i.noop, i.problem])).toEqual([
      ['LLM', false, undefined],
      ['Garden', false, undefined],
      [undefined, false, undefined],
    ])

    // Leave out the Life/Garden move.
    const res = await applyPlan(plan, new Set([0, 2]))
    expect(res).toEqual({ folders: 1, tags: 2, moved: 1, retagged: 2 })

    const folders = await getFoldersByScope('bookmark')
    expect(folders.map((f) => [f.name, f.parent_id ?? null])).toEqual([
      ['AI', null],
      ['LLM', 'AI'],
    ])
    expect((await getTags()).map((t) => t.name).sort()).toEqual([
      'liked',
      'rag',
    ])
    expect(await record(`${OWNER}_1`)).toMatchObject({
      folder: 'LLM',
      tags: ['rag'],
    })
    expect((await record(`${OWNER}_2`)).folder).toBe('AI')
    expect((await record(`likes_${OWNER}_3`)).tags).toEqual(['liked'])

    // Re-planning after apply: the applied items are now no-ops.
    const again = await loadPlan(proposal)
    expect(again.items.map((i) => i.noop)).toEqual([true, false, true])
  })
})
