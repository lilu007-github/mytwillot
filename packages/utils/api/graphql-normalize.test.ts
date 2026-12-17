/**
 * The Dec 2026 api.x.com GraphQL schema, normalized into the legacy shape.
 * Fixtures are synthetic but follow the structure of real responses captured
 * from the X web app (field names, nesting, typenames); ids and text are made
 * up so no real account data is committed.
 */
import { describe, it, expect } from 'vitest'

import {
  canonicalOperation,
  getResponseUserId,
  graphqlOperation,
  normalizeGraphQLResponse,
  relayUserRestId,
} from './graphql-normalize'
import { parseTimelineToRecords } from './timeline-parse'
import { getUserListRelationship, parseUserListToRecords } from './user-parse'

const OWNER = '1000'
const relayUser = (id: string) => Buffer.from(`User:${id}`).toString('base64')

function user(id: string, screen_name: string) {
  return {
    __typename: 'User',
    id: relayUser(id),
    rest_id: id,
    avatar: { image_url: `https://pbs.twimg.com/profile_images/${id}.jpg` },
    core: { name: `Name ${screen_name}`, screen_name },
  }
}

function tweet(id: string, author: ReturnType<typeof user>, extra: any = {}) {
  return {
    __typename: 'Tweet',
    rest_id: id,
    core: { user_results: { result: author } },
    counts: {
      bookmark_count: 3,
      favorite_count: 5,
      quote_count: 0,
      reply_count: 1,
      retweet_count: 2,
    },
    details: {
      created_at_ms: 1796916466000,
      full_text: `text of ${id} https://t.co/abc`,
      display_text_range: [0, 30],
      hashtag_entities: [],
      cashtag_entities: [],
    },
    legacy: { conversation_id_str: id, entities: {}, lang: 'en' },
    media_entities2: [],
    mention_entities: [],
    perspective: { bookmarked: true, favorited: false, retweeted: false },
    url_entities: [
      {
        url: 'https://t.co/abc',
        expanded_url: 'https://example.com/post',
        display_url: 'example.com/post',
      },
    ],
    views: { count: '421' },
    ...extra,
  }
}

function item(entryId: string, result: any) {
  return {
    entry_id: entryId,
    sort_index: '1884316193615890189',
    content: {
      __typename: 'TimelineTimelineItem',
      itemContent: {
        __typename: 'TimelineTweet',
        tweet_results: { rest_id: result.rest_id, result },
      },
    },
  }
}

function cursor(type: 'Top' | 'Bottom', value: string) {
  return {
    entry_id: `cursor-${type.toLowerCase()}-1`,
    sort_index: '1',
    content: {
      __typename: 'TimelineTimelineCursor',
      cursor_type: type,
      value,
    },
  }
}

const alice = user('2001', 'alice')
const bob = user('2002', 'bob')
const me = user(OWNER, 'me')

const quoted = tweet('3001', bob)
const video = {
  __typename: 'ApiMediaEntity',
  id_str: '4001',
  type: 'video',
  media_url_https: 'https://pbs.twimg.com/thumb.jpg',
  expanded_url: 'https://x.com/alice/status/3002/video/1',
  original_info: { width: 720, height: 1280 },
  video_info: {
    variants: [
      { content_type: 'application/x-mpegURL', url: 'https://v/a.m3u8' },
      { content_type: 'video/mp4', bitrate: 632000, url: 'https://v/a.mp4' },
    ],
  },
}

const bookmarkTimeline = {
  data: {
    bookmark_timeline_v2: {
      timeline: {
        instructions: [
          {
            __typename: 'TimelineAddEntries',
            entries: [
              item(
                'tweet-3002',
                tweet('3002', alice, {
                  media_entities2: [video],
                  quoted_tweet_results: { rest_id: '3001', result: quoted },
                  note_tweet: {
                    is_expandable: true,
                    note_tweet_results: {
                      result: {
                        text: 'the long version https://t.co/abc',
                        entity_set: {
                          urls: [
                            {
                              url: 'https://t.co/abc',
                              expanded_url: 'https://example.com/long',
                            },
                          ],
                        },
                      },
                    },
                  },
                }),
              ),
              item(
                'tweet-3003',
                tweet('3003', bob, {
                  url_entities: [],
                  details: {
                    created_at_ms: 1796816996000,
                    full_text: 'plain',
                  },
                }),
              ),
              cursor('Top', 'TOP'),
              cursor('Bottom', 'NEXT'),
            ],
          },
        ],
      },
    },
  },
}

describe('normalizeGraphQLResponse: bookmarks (BookmarkTimeline)', () => {
  const { docs, cursor: next } = parseTimelineToRecords(
    bookmarkTimeline,
    'bookmarks',
    OWNER,
  )

  it('parses every tweet and the bottom cursor', () => {
    expect(docs.map((d) => d.tweet_id)).toEqual(['3002', '3003'])
    expect(next).toBe('NEXT')
    expect(docs[0].id).toBe(`${OWNER}_3002`)
    // Bookmarked order comes from the entry, not the tweet date.
    expect(docs[0].sort_index).toBe('1884316193615890189')
  })

  it('maps author, dates, counts and viewer state', () => {
    const doc = docs[0]
    expect(doc.screen_name).toBe('alice')
    expect(doc.username).toBe('Name alice')
    expect(doc.user_id).toBe('2001')
    expect(doc.avatar_url).toBe('https://pbs.twimg.com/profile_images/2001.jpg')
    expect(doc.created_at).toBe(1796916466)
    expect(doc.favorite_count).toBe(5)
    expect(doc.bookmark_count).toBe(3)
    expect(doc.bookmarked).toBe(true)
    expect(doc.views_count).toBe('421')
    expect(doc.lang).toBe('en')
  })

  it('prefers note text, expands links, keeps media and the quote', () => {
    const doc = docs[0]
    expect(doc.full_text).toBe('the long version https://example.com/long')
    expect(doc.is_long_text).toBe(true)
    expect(doc.has_video).toBe(true)
    expect(doc.media_items[0].video_info.variants.at(-1).url).toBe(
      'https://v/a.mp4',
    )
    expect(doc.has_quote).toBe(true)
    expect(doc.quoted_tweet?.screen_name).toBe('bob')
    expect(doc.quoted_tweet?.full_text).toBe(
      'text of 3001 https://example.com/post',
    )
  })

  it('expands links when the new legacy entities are stubs', () => {
    const stubbed = tweet('3010', user('2001', 'alice'), {
      details: {
        created_at_ms: 1796916466000,
        full_text: 'https://t.co/art',
        display_text_range: [0, 16],
        hashtag_entities: [],
        cashtag_entities: [],
      },
      legacy: {
        conversation_id_str: '3010',
        // What X sends: only expanded_url, no short url or indices.
        entities: { urls: [{ expanded_url: 'https://x.com/i/article/9' }] },
        lang: 'zxx',
      },
      url_entities: [
        {
          url: 'https://t.co/art',
          expanded_url: 'https://x.com/i/article/9',
          display_url: 'x.com/i/article/9',
          indices: [0, 16],
        },
      ],
    })
    const {
      docs: [doc],
    } = parseTimelineToRecords(
      {
        data: {
          bookmark_timeline_v2: {
            timeline: {
              instructions: [
                {
                  __typename: 'TimelineAddEntries',
                  entries: [item('tweet-3010', stubbed)],
                },
              ],
            },
          },
        },
      },
      'bookmarks',
      OWNER,
    )
    expect(doc.full_text).toBe('https://x.com/i/article/9')
  })

  it('handles tweets without links or media', () => {
    const doc = docs[1]
    expect(doc.full_text).toBe('plain')
    expect(doc.has_quote).toBe(false)
    expect(doc.has_image || doc.has_video).toBe(false)
  })

  it('does not modify the input', () => {
    expect(
      (
        bookmarkTimeline.data.bookmark_timeline_v2.timeline.instructions[0]
          .entries[0] as any
      ).entryId,
    ).toBeUndefined()
  })
})

describe('normalizeGraphQLResponse: profile timelines', () => {
  const othersTweet = tweet('3101', alice)
  const myReply = tweet('3102', me, {
    reply_to_results: { rest_id: '3101' },
    reply_to_user_results: {
      rest_id: '2001',
      result: { __typename: 'User', core: { screen_name: 'alice' } },
    },
  })
  const replies = {
    data: {
      user_result_by_screen_name: {
        id: 'x',
        result: {
          id: relayUser(OWNER),
          profile_user_replies_timeline: {
            timeline: {
              instructions: [
                { __typename: 'TimelineClearCache' },
                {
                  __typename: 'TimelineAddEntries',
                  entries: [
                    {
                      entry_id: 'profile-conversation-1',
                      sort_index: '5',
                      content: {
                        __typename: 'TimelineTimelineModule',
                        items: [
                          {
                            entry_id: 'profile-conversation-1-tweet-3101',
                            item: {
                              itemContent: {
                                __typename: 'TimelineTweet',
                                tweet_results: { result: othersTweet },
                              },
                            },
                          },
                          {
                            entry_id: 'profile-conversation-1-tweet-3102',
                            item: {
                              itemContent: {
                                __typename: 'TimelineTweet',
                                tweet_results: { result: myReply },
                              },
                            },
                          },
                        ],
                      },
                    },
                    cursor('Bottom', 'MORE'),
                  ],
                },
              ],
            },
          },
        },
      },
    },
  }

  it('finds the timeline and keeps only the owner’s replies', () => {
    const { docs, cursor: next } = parseTimelineToRecords(
      replies,
      'replies',
      OWNER,
    )
    expect(docs.map((d) => d.tweet_id)).toEqual(['3102'])
    expect(docs[0].is_reply).toBe(true)
    expect(docs[0].reply_tweet_url).toBe('https://x.com/alice/status/3101')
    expect(docs[0].id).toBe(`replies_${OWNER}_3102`)
    expect(next).toBe('MORE')
  })

  it('reads the profile owner from the Relay id', () => {
    expect(getResponseUserId(replies)).toBe(OWNER)
  })

  it('pins the pinned tweet on the posts timeline', () => {
    const posts = {
      data: {
        user_result_by_screen_name: {
          result: {
            id: relayUser(OWNER),
            profile_user_originals_timeline: {
              timeline: {
                instructions: [
                  {
                    __typename: 'TimelinePinEntry',
                    entry: item('tweet-3201', tweet('3201', me)),
                  },
                  {
                    __typename: 'TimelineAddEntries',
                    entries: [item('tweet-3202', tweet('3202', me))],
                  },
                ],
              },
            },
          },
        },
      },
    }
    const { docs } = parseTimelineToRecords(posts, 'posts', OWNER)
    expect(docs.map((d) => d.tweet_id).sort()).toEqual(['3201', '3202'])
  })
})

describe('normalizeGraphQLResponse: user lists', () => {
  const following = {
    data: {
      user_result_by_screen_name: {
        result: {
          id: relayUser(OWNER),
          following_timeline: {
            timeline: {
              instructions: [
                { __typename: 'TimelineClearCache' },
                {
                  __typename: 'TimelineAddEntries',
                  entries: [
                    {
                      entry_id: 'user-2001',
                      sort_index: '9',
                      content: {
                        __typename: 'TimelineTimelineItem',
                        itemContent: {
                          __typename: 'TimelineUser',
                          user_results: {
                            result: {
                              ...user('2001', 'alice'),
                              rest_id: undefined,
                              legacy: {},
                              profile_bio: { description: 'hello' },
                              privacy: { protected: false },
                              verification: { is_blue_verified: true },
                            },
                          },
                        },
                      },
                    },
                    cursor('Bottom', '1|2'),
                  ],
                },
              ],
            },
          },
        },
      },
    },
  }

  it('parses users with an empty legacy object', () => {
    const users = parseUserListToRecords(following, 'following', OWNER, 7)
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      rest_id: '2001',
      owner_id: OWNER,
      relationship: 'following',
      name: 'Name alice',
      screen_name: 'alice',
      profile_image_url_https: 'https://pbs.twimg.com/profile_images/2001.jpg',
      description: 'hello',
      is_blue_verified: true,
      synced_at: 7,
    })
    expect(getResponseUserId(following)).toBe(OWNER)
  })
})

describe('operations and URLs', () => {
  it.each([
    [
      'https://api.x.com/graphql/abc/BookmarkTimeline?variables=%7B%7D',
      'Bookmarks',
    ],
    ['https://api.x.com/graphql/abc/likesQuery', 'Likes'],
    ['https://x.com/i/api/graphql/abc/Bookmarks?variables=%7B%7D', 'Bookmarks'],
    [
      'https://api.x.com/graphql/abc/fetchNotificationBadgeCountsQuery',
      'fetchNotificationBadgeCountsQuery',
    ],
  ])('%s → %s', (url, op) => {
    expect(graphqlOperation(url)).toBe(op)
  })

  it('rejects other hosts', () => {
    expect(graphqlOperation('https://evil.example/graphql/abc/Bookmarks')).toBe(
      null,
    )
    expect(
      graphqlOperation('https://x.com.evil.example/i/api/graphql/a/Bookmarks'),
    ).toBe(null)
  })

  it('maps new user-list operations to relationships', () => {
    expect(
      getUserListRelationship('https://api.x.com/graphql/a/followingQuery?v=1'),
    ).toBe('following')
    expect(
      getUserListRelationship(
        'https://api.x.com/graphql/a/verifiedFollowersQuery?v=1',
      ),
    ).toBe('follower')
    expect(
      getUserListRelationship('https://api.x.com/graphql/a/userFollowersQuery'),
    ).toBe(null)
  })

  it('keeps unknown names and decodes only Relay user ids', () => {
    expect(canonicalOperation('Somethingelse')).toBe('Somethingelse')
    expect(relayUserRestId(relayUser('42'))).toBe('42')
    expect(relayUserRestId(Buffer.from('Tweet:42').toString('base64'))).toBe('')
    expect(relayUserRestId('%%%')).toBe('')
  })

  it('passes non-object payloads through', () => {
    expect(normalizeGraphQLResponse(null)).toBe(null)
    expect(normalizeGraphQLResponse('x')).toBe('x')
  })
})
