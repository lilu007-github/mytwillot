/**
 * Write side of agent proposals (format: packages/utils/agent-proposals.ts).
 * The CLI never edits the user's data: it drops a proposal file into the
 * mirror folder, and the extension applies it after the user reviews it.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import {
  buildProposal,
  parseProposal,
  proposalPath,
  proposalsDir,
  type AgentProposal,
  type ProposalInput,
} from 'utils/agent-proposals'

import type { Dataset } from './data'

export function proposalContext(ds: Dataset) {
  const tweets = new Map<string, { bookmarked: boolean }>()
  for (const t of ds.tweets) {
    const prev = tweets.get(t.id)
    tweets.set(t.id, {
      bookmarked: !!prev?.bookmarked || t.category === 'bookmarks',
    })
  }
  return {
    ownerId: ds.account.owner_id,
    folders: ds.folders.map((f) => ({ name: f.name, parent: f.parent })),
    tweets,
  }
}

export function writeProposal(ds: Dataset, input: ProposalInput) {
  const proposal = buildProposal(input, proposalContext(ds))
  const file = join(ds.dir, proposalPath(proposal.owner_id, proposal.id))
  mkdirSync(join(file, '..'), { recursive: true })
  // Write then rename, so the extension never reads a half-written file.
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(proposal, null, 2) + '\n')
  renameSync(tmp, file)
  return { proposal, file }
}

export interface PendingProposal {
  file: string
  proposal?: AgentProposal
  error?: string
}

/** Proposals not yet applied or dismissed in the extension, oldest first. */
export function listProposals(ds: Dataset): PendingProposal[] {
  const dir = join(ds.dir, proposalsDir(ds.account.owner_id))
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .sort()
    .map((name) => {
      const file = join(dir, name)
      try {
        return {
          file,
          proposal: parseProposal(JSON.parse(readFileSync(file, 'utf8'))),
        }
      } catch (err) {
        return { file, error: (err as Error).message }
      }
    })
}
