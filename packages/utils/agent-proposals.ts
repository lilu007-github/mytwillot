/**
 * Agent proposals: the one way agents change data, always reviewed by a human.
 *
 * The CLI / MCP server never touches the extension's data. An agent that wants
 * bookmarks re-organized writes a proposal file into the mirror folder:
 *
 *   accounts/<owner_id>/proposals/<id>.json    AgentProposal
 *
 * The extension's options page lists pending proposals, shows each change
 * against the current data, applies only what the user ticks, then deletes the
 * file and re-mirrors. Everything here is pure so both sides share it.
 */
import { accountDir } from './agent-mirror'

export const AGENT_PROPOSAL_SCHEMA = 1
export const MAX_PROPOSAL_CHANGES = 2000
/** Folder and tag names: same limit the extension enforces. */
export const MAX_NAME_LENGTH = 50
const ID_PATTERN = /^[\w.-]{1,80}$/

export interface ProposalFolder {
  name: string
  /** Parent folder name, or null for top level. */
  parent: string | null
}

export interface ProposalChange {
  /** Tweet id (AgentTweet.id). */
  id: string
  /** Target folder name. Omitted = leave the folder alone. Bookmarks only. */
  folder?: string
  add_tags?: string[]
  remove_tags?: string[]
  /** One line on why, shown to the user while reviewing. */
  reason?: string
  /** The agent hesitated; reviewed first. `reason` says between what. */
  unsure?: boolean
}

export interface AgentProposal {
  schema: number
  id: string
  owner_id: string
  /** ISO 8601 */
  created_at: string
  title: string
  summary?: string
  /** Folders to create (parents before children). */
  folders: ProposalFolder[]
  changes: ProposalChange[]
}

export class ProposalError extends Error {
  constructor(public problems: string[]) {
    super(`Invalid proposal:\n- ${problems.join('\n- ')}`)
    this.name = 'ProposalError'
  }
}

export function proposalsDir(ownerId: string) {
  return `${accountDir(ownerId)}/proposals`
}

export function proposalPath(ownerId: string, id: string) {
  return `${proposalsDir(ownerId)}/${id}.json`
}

/** Sortable, filename-safe id: 20261209-101500-x7k2. */
export function newProposalId(now = new Date(), rand = Math.random()) {
  const stamp = now
    .toISOString()
    .replace(/\.\d+Z$/, '')
    .replace(/[-:]/g, '')
    .replace('T', '-')
  return `${stamp}-${rand.toString(36).slice(2, 6).padEnd(4, '0')}`
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

function nameProblem(kind: string, name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) {
    return `${kind} name must be a non-empty string`
  }
  if (name.trim().length > MAX_NAME_LENGTH) {
    return `${kind} name "${name}" is longer than ${MAX_NAME_LENGTH} characters`
  }
  return null
}

function stringList(
  value: unknown,
  label: string,
  problems: string[],
): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    problems.push(`${label}: must be an array of tag names`)
    return undefined
  }
  const out: string[] = []
  for (const tag of value) {
    const problem = nameProblem('Tag', tag)
    if (problem) problems.push(`${label}: ${problem}`)
    else if (!out.includes(tag.trim())) out.push(tag.trim())
  }
  return out
}

/**
 * Validate the shape of a proposal read from disk (extension) or built by the
 * CLI. Names are trimmed; anything off is reported, not silently dropped.
 */
export function parseProposal(raw: unknown): AgentProposal {
  const problems: string[] = []
  if (!isObject(raw)) throw new ProposalError(['Proposal must be an object'])

  const schema = raw.schema
  if (typeof schema !== 'number' || schema > AGENT_PROPOSAL_SCHEMA) {
    throw new ProposalError([
      `Unsupported proposal schema ${String(schema)} (this version reads ${AGENT_PROPOSAL_SCHEMA})`,
    ])
  }
  const id = raw.id
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    problems.push('id must be 1-80 letters, digits, "_", "-" or "."')
  }
  if (typeof raw.owner_id !== 'string' || !raw.owner_id) {
    problems.push('owner_id is required')
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (!title) problems.push('title is required')

  const folders: ProposalFolder[] = []
  if (raw.folders !== undefined && !Array.isArray(raw.folders)) {
    problems.push('folders must be an array')
  }
  for (const f of Array.isArray(raw.folders) ? raw.folders : []) {
    if (!isObject(f)) {
      problems.push('folders[] entries must be objects')
      continue
    }
    const problem = nameProblem('Folder', f.name)
    if (problem) {
      problems.push(problem)
      continue
    }
    const parent =
      typeof f.parent === 'string' && f.parent.trim() ? f.parent.trim() : null
    folders.push({ name: (f.name as string).trim(), parent })
  }

  const changes: ProposalChange[] = []
  if (!Array.isArray(raw.changes) || raw.changes.length === 0) {
    problems.push('changes must be a non-empty array')
  } else if (raw.changes.length > MAX_PROPOSAL_CHANGES) {
    problems.push(
      `Too many changes (${raw.changes.length}); split into proposals of at most ${MAX_PROPOSAL_CHANGES}`,
    )
  } else {
    const seen = new Set<string>()
    raw.changes.forEach((c, i) => {
      const at = `changes[${i}]`
      if (!isObject(c) || typeof c.id !== 'string' || !c.id) {
        problems.push(`${at}: id (tweet id) is required`)
        return
      }
      if (seen.has(c.id)) {
        problems.push(`${at}: tweet ${c.id} appears more than once`)
        return
      }
      seen.add(c.id)
      const before = problems.length
      const change: ProposalChange = { id: c.id }
      if (c.folder !== undefined) {
        const problem = nameProblem('Folder', c.folder)
        if (problem) problems.push(`${at}: ${problem}`)
        else change.folder = (c.folder as string).trim()
      }
      const add = stringList(c.add_tags, `${at}.add_tags`, problems)
      const remove = stringList(c.remove_tags, `${at}.remove_tags`, problems)
      if (add?.length) change.add_tags = add
      if (remove?.length) change.remove_tags = remove
      if (typeof c.reason === 'string' && c.reason.trim()) {
        change.reason = c.reason.trim()
      }
      if (c.unsure === true) change.unsure = true
      if (problems.length > before) return
      if (!change.folder && !change.add_tags && !change.remove_tags) {
        problems.push(`${at}: nothing to change (set folder or tags)`)
        return
      }
      changes.push(change)
    })
  }

  if (problems.length) throw new ProposalError(problems)
  return {
    schema: AGENT_PROPOSAL_SCHEMA,
    id: id as string,
    owner_id: raw.owner_id as string,
    created_at:
      typeof raw.created_at === 'string'
        ? raw.created_at
        : new Date(0).toISOString(),
    title,
    ...(typeof raw.summary === 'string' && raw.summary.trim()
      ? { summary: raw.summary.trim() }
      : {}),
    folders,
    changes,
  }
}

export interface ProposalInput {
  title: string
  summary?: string
  /** New folders; `name` may also be a "Parent/Child" path. */
  folders?: { name: string; parent?: string | null }[]
  /** `folder` may be a leaf name or a "Parent/Child" path. */
  changes: ProposalChange[]
}

export interface ProposalContext {
  ownerId: string
  /** Existing bookmark folders. */
  folders: { name: string; parent: string | null }[]
  /** Tweet id → is it bookmarked (folders apply to bookmarks only). */
  tweets: Map<string, { bookmarked: boolean }>
  now?: Date
  rand?: number
}

/**
 * Turn what an agent sends into a valid proposal for one account: resolve
 * "A/B" paths to leaf names, add missing folders (ancestors first), and reject
 * unknown tweets or folder moves on non-bookmarks, so the user only reviews
 * changes that can actually be applied.
 */
export function buildProposal(
  input: ProposalInput,
  ctx: ProposalContext,
): AgentProposal {
  const problems: string[] = []
  const known = new Map(ctx.folders.map((f) => [f.name, f.parent]))
  const created: ProposalFolder[] = []

  /** Conflict message → where it occurred (reported once per message). */
  const conflicts = new Map<string, string[]>()
  const pathOf = (name: string): string => {
    const seen = new Set<string>()
    const parts: string[] = []
    let cur: string | null = name
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      parts.unshift(cur)
      cur = known.get(cur) ?? null
    }
    return parts.join('/')
  }

  /**
   * Make sure the folder (and its path) exists; returns the leaf name.
   * Folder names are unique per account, so a path that places an existing
   * name under a different parent can't be honored: report it rather than
   * silently filing into the other folder.
   */
  const ensure = (
    path: string,
    at: string,
    explicitParent?: string | null,
  ): string => {
    const parts = path
      .split('/')
      .map((p) => p.trim())
      .filter(Boolean)
    if (!parts.length) return path
    let parent: string | null = null
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i]
      const placed = i > 0 || explicitParent !== undefined
      const wanted =
        i === 0 && parts.length === 1 && explicitParent !== undefined
          ? explicitParent || null
          : parent
      if (!known.has(name)) {
        if (wanted && !known.has(wanted)) ensure(wanted, at)
        known.set(name, wanted)
        created.push({ name, parent: wanted })
      } else if (placed && (known.get(name) ?? null) !== wanted) {
        const want = wanted ? `${pathOf(wanted)}/${name}` : name
        const problem = `folder "${want}" conflicts with existing "${pathOf(name)}"; folder names must be unique, so use "${pathOf(name)}" or a different name`
        conflicts.set(problem, [...(conflicts.get(problem) || []), at])
        return parts[parts.length - 1]
      }
      parent = name
    }
    return parts[parts.length - 1]
  }

  ;(input.folders || []).forEach((f, i) => {
    if (typeof f?.name === 'string' && f.name.trim()) {
      ensure(f.name, `folders[${i}]`, f.parent)
    }
  })

  const changes = (input.changes || []).map((c, i) => {
    const tweet = ctx.tweets.get(c?.id)
    if (c?.id && !tweet) {
      problems.push(`changes[${i}]: tweet ${c.id} is not in the mirror`)
    }
    if (c?.unsure && !(typeof c.reason === 'string' && c.reason.trim())) {
      problems.push(
        `changes[${i}]: unsure needs a reason saying what you hesitated between`,
      )
    }
    if (typeof c?.folder === 'string' && c.folder.trim()) {
      if (tweet && !tweet.bookmarked) {
        problems.push(
          `changes[${i}]: tweet ${c.id} is not a bookmark; folders only apply to bookmarks`,
        )
      }
      return { ...c, folder: ensure(c.folder, `changes[${i}]`) }
    }
    return c
  })

  for (const [problem, ats] of conflicts) {
    const where =
      ats.length > 3
        ? `${ats.slice(0, 3).join(', ')} and ${ats.length - 3} more`
        : ats.join(', ')
    problems.push(`${where}: ${problem}`)
  }

  const proposal = parseProposal({
    schema: AGENT_PROPOSAL_SCHEMA,
    id: newProposalId(ctx.now, ctx.rand),
    owner_id: ctx.ownerId,
    created_at: (ctx.now || new Date()).toISOString(),
    title: input.title,
    summary: input.summary,
    folders: created,
    changes,
  })
  if (problems.length) throw new ProposalError(problems)
  return proposal
}

// ---------------------------------------------------------------------------
// Review plan (extension side)
// ---------------------------------------------------------------------------

export interface PlanRecord {
  /** IndexedDB key of the stored record. */
  key: string
  tweet_id: string
  /** category_name, 'bookmarks' when missing. */
  category: string
  folder?: string | null
  tags?: string[]
  text: string
  screen_name: string
}

export interface PlanItem {
  index: number
  tweet_id: string
  text: string
  screen_name: string
  reason?: string
  unsure?: true
  /** Folder move on the bookmark record, when it would change anything. */
  folder?: { key: string; from: string | null; to: string }
  /** Tag edits per stored record (bookmark, like, ... copies of the tweet). */
  tags: { key: string; before: string[]; after: string[] }[]
  add_tags: string[]
  remove_tags: string[]
  /** Why nothing can be applied (tweet gone, not a bookmark), if so. */
  problem?: string
  /** Applies cleanly but changes nothing (already done). */
  noop: boolean
}

export interface ProposalPlan {
  items: PlanItem[]
  /** Folders the proposal would create that don't exist yet. */
  folders: ProposalFolder[]
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

export const countUnsure = (proposal: AgentProposal) =>
  proposal.changes.filter((c) => c.unsure).length

/** Compare a proposal with the current data: what each change would do. */
export function planProposal(
  proposal: AgentProposal,
  records: PlanRecord[],
  existingFolders: string[],
): ProposalPlan {
  const byTweet = new Map<string, PlanRecord[]>()
  for (const r of records) {
    const list = byTweet.get(r.tweet_id) || []
    list.push(r)
    byTweet.set(r.tweet_id, list)
  }
  const existing = new Set(existingFolders)

  const items = proposal.changes.map((c, index): PlanItem => {
    const copies = byTweet.get(c.id) || []
    const bookmark = copies.find((r) => r.category === 'bookmarks')
    const first = bookmark || copies[0]
    const item: PlanItem = {
      index,
      tweet_id: c.id,
      text: first?.text || '',
      screen_name: first?.screen_name || '',
      reason: c.reason,
      ...(c.unsure ? { unsure: true } : {}),
      tags: [],
      add_tags: c.add_tags || [],
      remove_tags: c.remove_tags || [],
      noop: false,
    }
    if (!first) {
      item.problem = 'Tweet is no longer in your data'
      return item
    }
    if (c.folder) {
      if (!bookmark) {
        item.problem = 'Not a bookmark; folders only apply to bookmarks'
        return item
      }
      if (bookmark.folder !== c.folder) {
        item.folder = {
          key: bookmark.key,
          from: bookmark.folder || null,
          to: c.folder,
        }
      }
    }
    if (item.add_tags.length || item.remove_tags.length) {
      for (const r of copies) {
        const before = r.tags || []
        const after = [
          ...before.filter((t) => !item.remove_tags.includes(t)),
          ...item.add_tags.filter(
            (t) => !before.includes(t) && !item.remove_tags.includes(t),
          ),
        ]
        if (!sameList(before, after)) {
          item.tags.push({ key: r.key, before, after })
        }
      }
    }
    item.noop = !item.folder && item.tags.length === 0
    return item
  })

  return {
    items,
    folders: proposal.folders.filter((f) => !existing.has(f.name)),
  }
}

/**
 * Folders and tags to create for the chosen items: only what they use, with
 * folder ancestors first so parents exist before their children.
 */
export function requiredForSelection(
  plan: ProposalPlan,
  selected: Set<number>,
  existingTags: string[],
) {
  const pending = new Map(plan.folders.map((f) => [f.name, f]))
  const folders: ProposalFolder[] = []
  const add = (name: string) => {
    const f = pending.get(name)
    if (!f) return
    pending.delete(name)
    if (f.parent) add(f.parent)
    folders.push(f)
  }
  const tags = new Set<string>()
  const have = new Set(existingTags)
  for (const item of plan.items) {
    if (!selected.has(item.index) || item.problem || item.noop) continue
    if (item.folder) add(item.folder.to)
    for (const t of item.add_tags) if (!have.has(t)) tags.add(t)
  }
  return { folders, tags: [...tags] }
}
