import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@solidjs/testing-library'

import {
  buildProposal,
  proposalPath,
  type ProposalChange,
} from 'utils/agent-proposals'
import { makePost, putRaw, resetEnv } from 'utils/test-utils'
import { TWEETS_TABLE_NAME_V2 } from 'utils/db/index'
import { getFolderCounts } from 'utils/db/folders'
import { fakeDir } from '../libs/fake-dir.test-helper'
import AgentProposals from './AgentProposals'

const files = new Map<string, string>()

vi.mock('../libs/vault', () => ({
  isVaultSyncSupported: () => true,
  ensurePermission: async () => 'granted',
}))
vi.mock('../libs/agent-mirror', () => ({
  getMirrorHandle: async () => fakeDir(files),
  autoMirror: () => {},
}))

const ids = ['1', '2', '3']

function queue(changes: ProposalChange[]) {
  const proposal = buildProposal(
    { title: 'Sort', changes },
    {
      ownerId: '111',
      folders: [],
      tweets: new Map(ids.map((id) => [id, { bookmarked: true }])),
      now: new Date('2026-12-01T00:00:00Z'),
    },
  )
  files.set(proposalPath('111', proposal.id), JSON.stringify(proposal))
}

beforeEach(async () => {
  await resetEnv('111')
  await putRaw(
    TWEETS_TABLE_NAME_V2,
    ids.map((id) => makePost('111', id, { full_text: `tweet ${id}` })),
  )
  files.clear()
})

afterEach(() => cleanup())

it('reviews by group, applies what is ticked, and undoes it', async () => {
  queue([
    { id: '1', folder: 'AI' },
    { id: '2', folder: 'AI' },
    { id: '3', folder: 'Money' },
  ])
  const first = render(() => <AgentProposals />)
  fireEvent.click(await screen.findByText('Review'))
  await screen.findByText('Apply 3 selected')
  // Collapsed: folders only, no tweets.
  expect(screen.queryByText(/tweet 1/)).toBeNull()

  const ai = screen.getByLabelText('AI') as HTMLInputElement
  fireEvent.click(screen.getByRole('button', { name: /^AI/ }))
  const tweet = screen.getByText(/tweet 1/).closest('label')!
  fireEvent.click(tweet.querySelector('input')!)
  expect(ai.indeterminate).toBe(true)
  fireEvent.click(screen.getByLabelText('Money'))
  fireEvent.click(screen.getByText('Apply 1 selected'))

  await screen.findByText(/^Applied "Sort": moved 1/)
  expect(await getFolderCounts('bookmark')).toEqual({ AI: 1 })

  // Still offered after visiting another page.
  first.unmount()
  render(() => <AgentProposals />)
  fireEvent.click(await screen.findByText('Undo last apply'))
  await screen.findByText(/^Undone: 1 item/)
  expect(await getFolderCounts('bookmark')).toEqual({})
  await waitFor(() => expect(screen.queryByText('Undo last apply')).toBeNull())
})

it('opens with the unsure changes first, ticked, with their target', async () => {
  queue([
    { id: '1', folder: 'Work/AI' },
    { id: '2', folder: 'Work/AI', unsure: true, reason: 'or Money' },
    { id: '3', folder: 'Money' },
  ])
  render(() => <AgentProposals />)
  fireEvent.click(await screen.findByText('Review'))
  await screen.findByText('Apply 3 selected')

  const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
  expect(boxes[0].getAttribute('aria-label')).toBe('Check these first')
  expect(screen.queryByText(/tweet 1/)).toBeNull()
  const row = screen.getByText(/tweet 2/).closest('label')!
  expect(row.textContent).toContain('→ Work/AI')
  expect(row.textContent).toContain('or Money')

  fireEvent.click(row.querySelector('input')!)
  fireEvent.click(screen.getByText('Apply 2 selected'))
  await screen.findByText(/^Applied "Sort": moved 2/)
  expect(await getFolderCounts('bookmark')).toEqual({ AI: 1, Money: 1 })
})
