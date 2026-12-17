/**
 * Bookmark triage (spec: .kiro/specs/bookmark-triage/spec.md): the queue of
 * saved items not yet given a verdict, with repeated saves of the same
 * material grouped, plus the user's goal files for the model to judge by.
 * Read-only; verdicts are written back as tags through proposals.
 */
import { readFileSync, statSync } from 'node:fs'
import type { AgentTweet } from 'utils/agent-mirror'

import { expandHome, readConfig, type XMarkConfig } from './data'

export type Verdict = 'act' | 'ref' | 'skip'
export type TriageTags = Record<Verdict, string>

export const DEFAULT_TRIAGE_TAGS: TriageTags = {
  act: '马上用',
  ref: '参考',
  skip: '放过',
}

export const MAX_GOAL_BYTES = 64 * 1024
export const TRIAGE_CATEGORIES = ['bookmarks', 'likes'] as const
export type TriageCategory = (typeof TRIAGE_CATEGORIES)[number]

/** Tweets linking more distinct resources than this are lists of links;
 * their links don't group (one list would merge everything it mentions). */
export const MAX_GROUPING_LINKS = 3

export function triageTags(config: XMarkConfig = readConfig()): TriageTags {
  const custom = config.triage_tags || {}
  const pick = (v: Verdict) =>
    typeof custom[v] === 'string' && custom[v]!.trim()
      ? custom[v]!.trim()
      : DEFAULT_TRIAGE_TAGS[v]
  return { act: pick('act'), ref: pick('ref'), skip: pick('skip') }
}

export interface GoalText {
  file: string
  text: string
  /** Why the text is missing or incomplete. */
  note?: string
}

export function readGoals(
  files: string[] = readConfig().goals || [],
  maxBytes = MAX_GOAL_BYTES,
): GoalText[] {
  return files.map((file) => {
    const path = expandHome(file)
    try {
      const size = statSync(path).size
      const buf = readFileSync(path)
      if (size <= maxBytes) return { file, text: buf.toString('utf8') }
      return {
        file,
        text: buf.subarray(0, maxBytes).toString('utf8'),
        note: `truncated to the first ${maxBytes} of ${size} bytes`,
      }
    } catch (err) {
      return { file, text: '', note: `unreadable: ${(err as Error).message}` }
    }
  })
}

const TRACKING_PARAM = /^(utm_\w+|ref|ref_src|ref_url|s|t|si|fbclid|gclid)$/i

/** Strip what doesn't change the resource: scheme, www., tracking params. */
export function normalizeUrl(raw: string): string | null {
  const trimmed = raw.replace(/[)\]}>.,;:!?'"，。；：！？、）】》]+$/u, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (host === 't.co') return null
  const tracking: string[] = []
  url.searchParams.forEach((_, key) => {
    if (TRACKING_PARAM.test(key)) tracking.push(key)
  })
  for (const key of tracking) url.searchParams.delete(key)
  url.searchParams.sort()
  const path = url.pathname.replace(/\/+$/, '')
  const query = url.searchParams.toString()
  return `${host}${path}${query ? '?' + query : ''}`
}

const X_HOSTS = new Set(['x.com', 'twitter.com', 'mobile.twitter.com'])

/** What a tweet points at: the quoted tweet, linked tweets, X articles and
 * external pages. Same key anywhere = same material. */
export function materialKeys(t: AgentTweet): string[] {
  const keys = new Set<string>()
  if (t.quoted?.id) keys.add(`status:${t.quoted.id}`)
  const links = new Set<string>()
  for (const raw of t.text.match(/https?:\/\/[^\s<>"]+/g) || []) {
    const url = normalizeUrl(raw)
    if (!url) continue
    const [host, ...rest] = url.split('/')
    if (X_HOSTS.has(host)) {
      const article = url.match(/\/i\/article\/(\d+)/)
      const status = url.match(/\/status\/(\d+)/)
      if (article) links.add(`article:${article[1]}`)
      else if (status && status[1] !== t.id) links.add(`status:${status[1]}`)
      continue
    }
    if (rest.length) links.add(`url:${url}`)
  }
  if (links.size <= MAX_GROUPING_LINKS) for (const k of links) keys.add(k)
  return [...keys]
}

function compareSaved(a: AgentTweet, b: AgentTweet): number {
  const ai = a.sort_index
  const bi = b.sort_index
  if (ai && bi && /^\d+$/.test(ai) && /^\d+$/.test(bi)) {
    const d = BigInt(bi) - BigInt(ai)
    if (d !== 0n) return d > 0n ? 1 : -1
  }
  return b.created_at.localeCompare(a.created_at)
}

/** The material key most tweets in the group point at (needs ≥ 2). */
function sharedKey(
  group: AgentTweet[],
  keysOf: Map<string, string[]>,
): string | null {
  const counts = new Map<string, number>()
  for (const id of new Set(group.map((t) => t.id))) {
    for (const key of new Set(keysOf.get(`tweet:${id}`) || [])) {
      counts.set(key, (counts.get(key) || 0) + 1)
    }
  }
  let best: string | null = null
  let most = 1
  for (const [key, n] of counts) {
    if (n > most) {
      best = key
      most = n
    }
  }
  return best
}

export interface TriageGroup {
  /** Shared material ("url:…", "article:…", "status:…") or "tweet:<id>". */
  key: string
  /** Untriaged items of the requested category, most recently saved first. */
  items: AgentTweet[]
  /** Distinct tweets about this material across all saved data. */
  saved_count: number
  /** An earlier verdict on the same material, if any. */
  already: { tag: string; ids: string[] } | null
}

export interface TriageQueue {
  category: TriageCategory
  tags: TriageTags
  /** Untriaged items in the category (all of them, not just this page). */
  pending: number
  groups: TriageGroup[]
}

export function triageQueue(
  tweets: AgentTweet[],
  opts: { category?: TriageCategory; limit?: number; tags?: TriageTags } = {},
): TriageQueue {
  const category = opts.category || 'bookmarks'
  const limit = opts.limit ?? 30
  const tags = opts.tags || triageTags()
  const verdictTags = [tags.act, tags.ref, tags.skip]
  const verdictOf = (t: AgentTweet) =>
    verdictTags.find((tag) => t.tags.includes(tag)) || null

  // Union-find over distinct tweet ids joined by shared material keys.
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    let cur = x
    while (cur !== root) {
      const next = parent.get(cur)!
      parent.set(cur, root)
      cur = next
    }
    return root
  }
  const union = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }
  const owner = new Map<string, string>()
  const keysOf = new Map<string, string[]>()
  for (const t of tweets) {
    const node = `tweet:${t.id}`
    if (!parent.has(node)) parent.set(node, node)
    // A tweet is also material itself: quoting or linking a saved tweet
    // joins its group.
    const keys = [...materialKeys(t), `status:${t.id}`]
    keysOf.set(node, [...(keysOf.get(node) || []), ...keys])
    for (const key of keys) {
      const first = owner.get(key)
      if (first) union(node, first)
      else owner.set(key, node)
    }
  }

  const members = new Map<string, AgentTweet[]>()
  for (const t of tweets) {
    const root = find(`tweet:${t.id}`)
    const list = members.get(root) || []
    list.push(t)
    members.set(root, list)
  }

  const queued = tweets
    .filter((t) => t.category === category && !verdictOf(t))
    .sort(compareSaved)

  const groups: TriageGroup[] = []
  const seen = new Set<string>()
  for (const t of queued) {
    const root = find(`tweet:${t.id}`)
    if (seen.has(root)) continue
    seen.add(root)
    const all = members.get(root) || [t]
    const items = all
      .filter((x) => x.category === category && !verdictOf(x))
      .sort(compareSaved)
    const decided = all.filter((x) => verdictOf(x)).sort(compareSaved)
    groups.push({
      key: sharedKey(all, keysOf) || `tweet:${t.id}`,
      items,
      saved_count: new Set(all.map((x) => x.id)).size,
      already: decided.length
        ? {
            tag: verdictOf(decided[0])!,
            ids: [...new Set(decided.map((x) => x.id))],
          }
        : null,
    })
    if (groups.length >= limit) break
  }

  return { category, tags, pending: queued.length, groups }
}
