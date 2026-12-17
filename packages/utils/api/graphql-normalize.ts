/**
 * X's web app moved its GraphQL API (Dec 2026) from
 * `https://x.com/i/api/graphql/{queryId}/{Operation}` to
 * `https://api.x.com/graphql/{queryId}/{operation}`, renamed the timeline
 * operations, and switched responses to a new (Relay-style) schema:
 *
 * - entries: `entry_id` / `sort_index`, types only in `__typename`
 * - tweets: text and dates in `details`, counts in `counts`, viewer state in
 *   `perspective`, media in `media_entities2`, links in `url_entities`; the
 *   tweet's `legacy` keeps only a few fields
 * - users: `core.{name,screen_name}`, `avatar.image_url`, empty `legacy`, and
 *   the timeline owner's numeric id only inside the base64 Relay `id`
 *
 * The old endpoints still answer direct calls (the active sync uses them), so
 * both shapes exist. Rather than teach every parser two schemas, responses are
 * normalized here into the legacy shape. Legacy responses pass through
 * unchanged; only missing fields are filled in.
 */

/** Matches both GraphQL URL forms; groups: queryId, operation. */
export const GRAPHQL_URL_RE =
  /^https:\/\/(?:x\.com\/i\/api|api\.x\.com)\/graphql\/([^/]+)\/([^/?#]+)/

/** webRequest URL filters covering both GraphQL hosts. */
export const GRAPHQL_URL_PATTERNS = [
  'https://x.com/i/api/graphql/*',
  'https://api.x.com/graphql/*',
]

/**
 * New operation name → the legacy name the rest of the code keys on.
 * Mirrored in `x-bookmarks/public/captureGraphql.js` (plain JS, not bundled).
 */
export const OPERATION_ALIASES: Record<string, string> = {
  BookmarkTimeline: 'Bookmarks',
  likesQuery: 'Likes',
  UserOriginalsTimeline: 'UserTweets',
  UserRepliesTimeline: 'UserTweetsAndReplies',
  UserVideoTimeline: 'UserMedia',
  followersQuery: 'Followers',
  followingQuery: 'Following',
  verifiedFollowersQuery: 'BlueVerifiedFollowers',
}

export function canonicalOperation(operation: string): string {
  return OPERATION_ALIASES[operation] || operation
}

/** The canonical operation of a GraphQL URL, or null for other URLs. */
export function graphqlOperation(url: string): string | null {
  const match = url.match(GRAPHQL_URL_RE)
  return match ? canonicalOperation(match[2]) : null
}

function decodeBase64(value: string): string {
  try {
    return typeof atob === 'function'
      ? atob(value)
      : Buffer.from(value, 'base64').toString('binary')
  } catch {
    return ''
  }
}

/** `VXNlcjoxMjM=` ("User:123") → "123"; '' if not a Relay user id. */
export function relayUserRestId(id: unknown): string {
  if (typeof id !== 'string') {
    return ''
  }
  const match = decodeBase64(id).match(/^User:(\d+)$/)
  return match ? match[1] : ''
}

/**
 * Numeric id of the user a timeline response belongs to (profile timelines,
 * likes, follower lists), or '' when the response doesn't say.
 */
export function getResponseUserId(json: any): string {
  const data = json?.data
  if (!data || typeof data !== 'object') {
    return ''
  }
  const legacy = data.user?.result
  if (legacy?.rest_id) {
    return String(legacy.rest_id)
  }
  for (const key of Object.keys(data)) {
    if (key.startsWith('user_result')) {
      const result = data[key]?.result
      if (result?.rest_id) {
        return String(result.rest_id)
      }
      const id = relayUserRestId(result?.id)
      if (id) {
        return id
      }
    }
  }
  return ''
}

function isObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function fillMissing(target: Record<string, any>, values: Record<string, any>) {
  for (const [key, value] of Object.entries(values)) {
    if (target[key] === undefined && value !== undefined) {
      target[key] = value
    }
  }
}

/** Missing, or a list whose entries lack the legacy `indices` field. */
function isStubList(list: unknown): boolean {
  return (
    !Array.isArray(list) ||
    list.some((entry) => !isObject(entry) || !Array.isArray(entry.indices))
  )
}

function normalizeUser(user: Record<string, any>) {
  if (!isObject(user.core) || typeof user.core.screen_name !== 'string') {
    return
  }
  if (!isObject(user.legacy)) {
    user.legacy = {}
  }
  const bio = user.profile_bio || {}
  fillMissing(user.legacy, {
    name: user.core.name,
    screen_name: user.core.screen_name,
    created_at: user.core.created_at,
    profile_image_url_https: user.avatar?.image_url,
    description: typeof bio.description === 'string' ? bio.description : '',
    location: user.location?.location,
    protected: user.privacy?.protected,
  })
  if (!user.rest_id) {
    const id = relayUserRestId(user.id)
    if (id) {
      user.rest_id = id
    }
  }
  if (user.is_blue_verified === undefined && user.verification) {
    user.is_blue_verified = !!user.verification.is_blue_verified
  }
}

function normalizeTweet(tweet: Record<string, any>) {
  const details = tweet.details
  if (!isObject(details) || typeof details.full_text !== 'string') {
    return
  }
  if (!isObject(tweet.legacy)) {
    tweet.legacy = {}
  }
  const legacy = tweet.legacy
  const counts = tweet.counts || {}
  const perspective = tweet.perspective || {}
  const author = tweet.core?.user_results?.result || {}
  const media = Array.isArray(tweet.media_entities2)
    ? tweet.media_entities2
    : []
  const quoted = tweet.quoted_tweet_results
  const replyTo = tweet.reply_to_results?.rest_id
  const replyUser = tweet.reply_to_user_results?.result

  fillMissing(legacy, {
    id_str: tweet.rest_id,
    full_text: details.full_text,
    created_at: Number.isFinite(details.created_at_ms)
      ? new Date(details.created_at_ms).toUTCString()
      : undefined,
    user_id_str: author.rest_id || relayUserRestId(author.id) || undefined,
    display_text_range: details.display_text_range,
    bookmark_count: counts.bookmark_count,
    favorite_count: counts.favorite_count,
    quote_count: counts.quote_count,
    reply_count: counts.reply_count,
    retweet_count: counts.retweet_count,
    bookmarked: perspective.bookmarked,
    favorited: perspective.favorited,
    retweeted: perspective.retweeted,
    is_quote_status: !!quoted,
    in_reply_to_status_id_str: replyTo,
    in_reply_to_user_id_str: replyUser?.rest_id,
    in_reply_to_screen_name: replyUser?.core?.screen_name,
  })

  if (!isObject(legacy.entities)) {
    legacy.entities = {}
  }
  const entities = {
    urls: tweet.url_entities,
    user_mentions: tweet.mention_entities,
    hashtags: details.hashtag_entities,
    symbols: details.cashtag_entities,
  }
  for (const [key, value] of Object.entries(entities)) {
    // The new legacy.entities lists are stubs too (urls carry only
    // {expanded_url}, no short url or indices), so link expansion would find
    // nothing to replace. Real legacy entries always have indices.
    if (Array.isArray(value) && isStubList(legacy.entities[key])) {
      legacy.entities[key] = value
    }
  }
  if (media.length > 0) {
    // The new legacy.entities.media is a stub ({expanded_url} only).
    legacy.entities.media = media
    if (!isObject(legacy.extended_entities)) {
      legacy.extended_entities = { media }
    }
  }

  if (quoted && !tweet.quoted_status_result) {
    tweet.quoted_status_result = quoted
  }
  if (legacy.retweeted_status_results && !legacy.retweeted_status_result) {
    legacy.retweeted_status_result = legacy.retweeted_status_results
  }
}

const TIMELINE_TYPES = new Set([
  'TimelineTimelineItem',
  'TimelineTimelineModule',
  'TimelineTimelineCursor',
])

function normalizeNode(node: Record<string, any>) {
  if (node.entry_id !== undefined && node.entryId === undefined) {
    node.entryId = node.entry_id
  }
  if (node.sort_index !== undefined && node.sortIndex === undefined) {
    node.sortIndex = node.sort_index
  }
  if (node.item_content !== undefined && node.itemContent === undefined) {
    node.itemContent = node.item_content
  }
  if (node.module_items !== undefined && node.moduleItems === undefined) {
    node.moduleItems = node.module_items
  }
  const type = node.__typename
  if (typeof type === 'string') {
    if (TIMELINE_TYPES.has(type) && node.entryType === undefined) {
      node.entryType = type
    }
    if (type === 'TimelineTimelineCursor' && node.cursorType === undefined) {
      node.cursorType = node.cursor_type
    }
    if (
      (type === 'TimelineTweet' || type === 'TimelineUser') &&
      node.itemType === undefined
    ) {
      node.itemType = type
    }
    if (type === 'Tweet') {
      normalizeTweet(node)
    } else if (type === 'User') {
      normalizeUser(node)
    }
  }
}

function walk(value: unknown, parentKey: string) {
  if (Array.isArray(value)) {
    for (const item of value) {
      // Instructions carry their kind only in __typename now.
      if (
        parentKey === 'instructions' &&
        isObject(item) &&
        item.type === undefined &&
        typeof item.__typename === 'string'
      ) {
        item.type = item.__typename
      }
      walk(item, parentKey)
    }
    return
  }
  if (!isObject(value)) {
    return
  }
  normalizeNode(value)
  for (const key of Object.keys(value)) {
    walk(value[key], key)
  }
}

/**
 * Move a new-style user-scoped timeline
 * (`data.user_result_by_*.result.<something>_timeline*.timeline`) to the
 * legacy `data.user.result.timeline(_v2).timeline` paths.
 */
function relocateUserTimeline(data: Record<string, any>) {
  if (data.user || data.bookmark_timeline_v2) {
    return
  }
  for (const key of Object.keys(data)) {
    if (!key.startsWith('user_result')) {
      continue
    }
    const result = data[key]?.result
    if (!isObject(result)) {
      continue
    }
    for (const field of Object.keys(result)) {
      const timeline = result[field]?.timeline
      if (/timeline/i.test(field) && Array.isArray(timeline?.instructions)) {
        data.user = {
          result: {
            rest_id: result.rest_id || relayUserRestId(result.id),
            timeline: { timeline },
            timeline_v2: { timeline },
          },
        }
        return
      }
    }
  }
}

/**
 * Return a copy of a GraphQL response in the legacy shape the parsers read.
 * Safe to call on legacy responses (fields already present are kept).
 */
export function normalizeGraphQLResponse<T = any>(json: T): T {
  if (!isObject(json)) {
    return json
  }
  const copy = structuredClone(json) as any
  if (isObject(copy.data)) {
    relocateUserTimeline(copy.data)
  }
  walk(copy, '')
  return copy
}
