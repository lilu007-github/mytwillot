/**
 * Review and apply proposals that agents queue in the mirror folder
 * (format and planning: utils/agent-proposals). Nothing is applied without
 * the user ticking it in the options page.
 */
import {
  parseProposal,
  planProposal,
  proposalsDir,
  requiredForSelection,
  type AgentProposal,
  type PlanRecord,
  type ProposalPlan,
} from 'utils/agent-proposals'
import { iterate, updateFolder } from 'utils/db/tweets'
import {
  createFolder,
  deleteFolder,
  getFolderCounts,
  getFoldersByScope,
} from 'utils/db/folders'
import {
  createTag,
  deleteTag,
  getTagCounts,
  getTags,
  setTweetTags,
} from 'utils/db/tags'
import { getCurrentUserId } from 'utils/storage'

import { folderPaths } from './proposal-groups'

export interface PendingProposal {
  /** File name inside the proposals folder. */
  name: string
  proposal?: AgentProposal
  error?: string
}

async function openProposalsDir(handle: any, ownerId: string) {
  let dir = handle
  try {
    for (const part of proposalsDir(ownerId).split('/')) {
      dir = await dir.getDirectoryHandle(part)
    }
    return dir
  } catch (err: any) {
    if (err?.name === 'NotFoundError') return null
    throw err
  }
}

/** Proposals for the active account, oldest first. */
export async function listPendingProposals(
  handle: any,
): Promise<PendingProposal[]> {
  const ownerId = await getCurrentUserId()
  if (!ownerId) return []
  const dir = await openProposalsDir(handle, ownerId)
  if (!dir) return []

  const pending: PendingProposal[] = []
  for await (const [name, entry] of dir.entries()) {
    if (entry.kind !== 'file' || !name.endsWith('.json')) continue
    if (name.startsWith('.')) continue
    try {
      const text = await (await entry.getFile()).text()
      const proposal = parseProposal(JSON.parse(text))
      if (proposal.owner_id !== ownerId) {
        throw new Error('Proposal is for a different account')
      }
      pending.push({ name, proposal })
    } catch (err: any) {
      pending.push({ name, error: err?.message || String(err) })
    }
  }
  return pending.sort((a, b) => a.name.localeCompare(b.name))
}

/** Delete a proposal file once it has been applied or dismissed. */
export async function removeProposal(handle: any, name: string) {
  const ownerId = await getCurrentUserId()
  const dir = ownerId && (await openProposalsDir(handle, ownerId))
  if (!dir) return
  try {
    await dir.removeEntry(name)
  } catch (err: any) {
    if (err?.name !== 'NotFoundError') throw err
  }
}

/** What each change would do to the data as it is now. */
export async function loadPlan(proposal: AgentProposal): Promise<ProposalPlan> {
  const ids = new Set(proposal.changes.map((c) => c.id))
  const [records, folders] = await Promise.all([
    iterate((r) => ids.has(r.tweet_id)),
    getFoldersByScope('bookmark'),
  ])
  const planRecords: PlanRecord[] = records.map((r) => ({
    key: r.id,
    tweet_id: r.tweet_id,
    category: r.category_name || 'bookmarks',
    folder: r.folder || null,
    tags: r.tags || [],
    text: r.full_text || '',
    screen_name: r.screen_name || '',
  }))
  return planProposal(
    proposal,
    planRecords,
    folders.map((f) => f.name),
  )
}

export interface ApplyResult {
  folders: number
  tags: number
  moved: number
  retagged: number
  undo: UndoRecord
}

/** Folder name → path, counting the folders the plan would create. */
export async function planFolderPaths(plan: ProposalPlan) {
  const existing = await getFoldersByScope('bookmark')
  return folderPaths([
    ...existing.map((f) => ({ name: f.name, parent: f.parent_id })),
    ...plan.folders,
  ])
}

/** What applying changed, so it can be put back. */
export interface UndoRecord {
  owner_id: string
  folders: { key: string; from: string | null; to: string }[]
  tags: { key: string; before: string[]; after: string[] }[]
  created_folders: string[]
  created_tags: string[]
}

/** Apply the selected plan items (by index). */
export async function applyPlan(
  plan: ProposalPlan,
  selected: Set<number>,
): Promise<ApplyResult> {
  const existingTags = (await getTags()).map((t) => t.name)
  const need = requiredForSelection(plan, selected, existingTags)
  const existingFolders = new Set(
    (await getFoldersByScope('bookmark')).map((f) => f.name),
  )

  const undo: UndoRecord = {
    owner_id: await getCurrentUserId(),
    folders: [],
    tags: [],
    created_folders: [],
    created_tags: need.tags,
  }

  // Parents come first, so each parent exists before its children.
  for (const f of need.folders) {
    if (existingFolders.has(f.name)) continue
    await createFolder(f.name, 'bookmark', f.parent)
    existingFolders.add(f.name)
    undo.created_folders.push(f.name)
  }
  for (const name of need.tags) {
    await createTag(name)
  }

  const moves = new Map<string, string[]>()
  let retagged = 0
  for (const item of plan.items) {
    if (!selected.has(item.index) || item.problem || item.noop) continue
    if (item.folder) {
      const keys = moves.get(item.folder.to) || []
      keys.push(item.folder.key)
      moves.set(item.folder.to, keys)
      undo.folders.push(item.folder)
    }
    for (const t of item.tags) {
      await setTweetTags(t.key, t.after)
      undo.tags.push(t)
      retagged++
    }
  }
  let moved = 0
  for (const [folder, keys] of moves) {
    moved += (await updateFolder(keys, folder)).succeeded.length
  }

  return {
    folders: undo.created_folders.length,
    tags: need.tags.length,
    moved,
    retagged,
    undo,
  }
}

export interface UndoResult {
  restored: number
  /** Records left alone because they were changed again or are gone. */
  kept: number
}

const sameTags = (a: string[], b: string[]) =>
  a.length === b.length && a.every((t, i) => t === b[i])

/**
 * Put back what applyPlan changed. Anything the user has changed since stays
 * as it is, and folders or tags it created are removed only if unused.
 */
export async function undoApply(undo: UndoRecord): Promise<UndoResult> {
  if ((await getCurrentUserId()) !== undo.owner_id) {
    throw new Error('Switch back to the account this was applied to')
  }
  const keys = new Set([...undo.folders, ...undo.tags].map((c) => c.key))
  const records = new Map(
    (await iterate((r) => keys.has(r.id))).map((r) => [r.id, r]),
  )
  const existing = new Set(
    (await getFoldersByScope('bookmark')).map((f) => f.name),
  )
  const restored = new Set<string>()
  const kept = new Set<string>()

  const moves = new Map<string, string[]>()
  for (const { key, from, to } of undo.folders) {
    if (records.get(key)?.folder !== to) {
      kept.add(key)
      continue
    }
    // Back to Unsorted if the old folder has been deleted meanwhile.
    const target = from && existing.has(from) ? from : ''
    moves.set(target, [...(moves.get(target) || []), key])
    restored.add(key)
  }
  for (const [folder, moved] of moves) await updateFolder(moved, folder)

  for (const { key, before, after } of undo.tags) {
    if (sameTags(records.get(key)?.tags || [], after) && records.has(key)) {
      await setTweetTags(key, before)
      restored.add(key)
    } else kept.add(key)
  }

  const folderCounts = await getFolderCounts('bookmark')
  // Children were created after their parents, so remove them first.
  for (const name of [...undo.created_folders].reverse()) {
    const folders = await getFoldersByScope('bookmark')
    if (
      folders.some((f) => f.name === name) &&
      !folders.some((f) => f.parent_id === name) &&
      !folderCounts[name]
    ) {
      await deleteFolder(name, 'bookmark')
    }
  }
  const tagCounts = await getTagCounts()
  for (const name of undo.created_tags) {
    if (!tagCounts[name]) await deleteTag(name)
  }

  return { restored: restored.size, kept: kept.size }
}
