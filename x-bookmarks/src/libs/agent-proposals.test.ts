import { beforeEach, describe, it, expect } from 'vitest'

import { makePost, putRaw, resetEnv } from 'utils/test-utils'
import { TWEETS_TABLE_NAME_V2 } from 'utils/db/index'
import { createFolder, getFoldersByScope } from 'utils/db/folders'
import { getTags, setTweetTags } from 'utils/db/tags'
import { iterate, updateFolder } from 'utils/db/tweets'
import { setCurrentUserId } from 'utils/storage'
import { buildProposal, proposalPath } from 'utils/agent-proposals'

import {
  applyPlan,
  listPendingProposals,
  loadPlan,
  planFolderPaths,
  removeProposal,
  undoApply,
} from './agent-proposals'
import { fakeDir } from './fake-dir.test-helper'
import { groupPlan } from './proposal-groups'

const OWNER = '111'

const record = async (key: string) => (await iterate((r) => r.id === key))[0]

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
    expect(res).toMatchObject({ folders: 1, tags: 2, moved: 1, retagged: 2 })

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

  it('undoes an apply, leaving later edits alone', async () => {
    const proposal = queue(
      new Map(),
      {
        title: 'Organize',
        changes: [
          {
            id: '1',
            folder: 'New/Sub',
            add_tags: ['rag'],
            remove_tags: ['old'],
          },
          { id: '2', folder: 'New/Kept' },
          { id: '3', add_tags: ['liked'] },
        ],
      },
      new Date('2026-12-01T00:00:00Z'),
    )
    const names = async () =>
      (await getFoldersByScope('bookmark')).map((f) => f.name).sort()

    const plan = await loadPlan(proposal)
    const all = new Set([0, 1, 2])
    const first = await applyPlan(plan, all)
    expect(await names()).toEqual(['AI', 'Kept', 'New', 'Sub'])
    expect(await undoApply(first.undo)).toEqual({ restored: 3, kept: 0 })
    expect(await names()).toEqual(['AI'])
    expect(await getTags()).toEqual([])
    expect((await record(`${OWNER}_1`)).folder).toBeFalsy()
    expect((await record(`${OWNER}_1`)).tags).toEqual(['old'])
    expect((await record(`${OWNER}_2`)).folder).toBe('AI')
    expect((await record(`likes_${OWNER}_3`)).tags || []).toEqual([])

    // The like is retagged and tweet 1 refiled by hand before undoing.
    const second = await applyPlan(await loadPlan(proposal), all)
    await setTweetTags(`likes_${OWNER}_3`, ['liked', 'mine'])
    await updateFolder([`${OWNER}_1`], 'Kept')
    expect(await undoApply(second.undo)).toEqual({ restored: 2, kept: 2 })
    expect((await record(`${OWNER}_1`)).folder).toBe('Kept')
    expect((await record(`likes_${OWNER}_3`)).tags).toEqual(['liked', 'mine'])
    // Still used, so they stay; the empty one goes.
    expect(await names()).toEqual(['AI', 'Kept', 'New'])
    expect((await getTags()).map((t) => t.name)).toEqual(['liked'])

    await setCurrentUserId('222')
    await expect(undoApply(second.undo)).rejects.toThrow(/Switch back/)
  })

  it('groups a plan by target folder, then by tag edits', async () => {
    const plan = await loadPlan(
      queue(
        new Map(),
        {
          title: 'Mixed',
          changes: [
            { id: '3', add_tags: ['liked'] },
            { id: '1', folder: 'AI/LLM' },
            { id: '2', folder: 'AI/LLM' },
          ],
        },
        new Date('2026-12-01T00:00:00Z'),
      ),
    )
    plan.items.push({ ...plan.items[0], index: 3, noop: true })
    const { groups, skipped } = groupPlan(plan, await planFolderPaths(plan))
    expect(groups.map((g) => [g.label, g.items.length, g.refiled])).toEqual([
      ['AI/LLM', 2, 1],
      ['+ liked', 1, 0],
    ])
    expect(skipped.map((i) => i.index)).toEqual([3])

    // Unsure ones move to the top group and are counted only there.
    plan.items[1].unsure = true
    expect(
      groupPlan(plan, await planFolderPaths(plan)).groups.map((g) => [
        g.label,
        g.items.map((i) => i.index),
      ]),
    ).toEqual([
      ['Check these first', [1]],
      ['+ liked', [0]],
      ['AI/LLM', [2]],
    ])
  })
})
