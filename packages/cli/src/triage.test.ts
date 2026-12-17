import { beforeEach, describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadDataset, updateConfig } from './data'
import { at, storedTweet, writeMirror } from './fixture.test-helper'
import {
  DEFAULT_TRIAGE_TAGS,
  materialKeys,
  normalizeUrl,
  readGoals,
  triageQueue,
  triageTags,
} from './triage'

beforeEach(() => {
  process.env.XMARK_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'xmark-cfg-'))
})

const tags = DEFAULT_TRIAGE_TAGS

function load(tweets: any[]) {
  return loadDataset(writeMirror([{ ownerId: 'me', screenName: 'Me', tweets }]))
    .tweets
}

const bm = (id: string, sort: string, extra: Record<string, unknown> = {}) =>
  storedTweet({
    id: `me_${id}`,
    tweet_id: id,
    sort_index: sort,
    category_name: 'bookmarks',
    ...extra,
  })

describe('normalizeUrl', () => {
  it('drops scheme, www, tracking params, trailing slashes and punctuation', () => {
    expect(
      normalizeUrl('https://www.Example.com/course/?utm_source=x&b=2&a=1'),
    ).toBe('example.com/course?a=1&b=2')
    expect(normalizeUrl('http://example.com/course）。')).toBe(
      'example.com/course',
    )
    expect(normalizeUrl('https://t.co/abc')).toBeNull()
    expect(normalizeUrl('not a url')).toBeNull()
  })
})

describe('materialKeys', () => {
  it('keys quoted tweets, linked tweets, X articles and pages', () => {
    const [t] = load([
      bm('5', '5', {
        full_text:
          'read https://x.com/i/article/77 and https://x.com/bob/status/9?s=20 ' +
          'and https://x.com/me/status/5 plus https://docs.example.com/a https://t.co/z',
        quoted_tweet: { tweet_id: '8', screen_name: 'q', full_text: 'q' },
      }),
    ])
    expect(materialKeys(t).sort()).toEqual([
      'article:77',
      'status:8',
      'status:9',
      'url:docs.example.com/a',
    ])
  })

  it('ignores the links of link lists, and bare domains', () => {
    const links = [1, 2, 3, 4].map((n) => `https://site${n}.com/page`).join(' ')
    const [list, bare] = load([
      bm('1', '2', { full_text: `best courses ${links}` }),
      bm('2', '1', { full_text: 'see https://github.com/' }),
    ])
    expect(materialKeys(list)).toEqual([])
    expect(materialKeys(bare)).toEqual([])
  })
})

describe('triageQueue', () => {
  it('lists untriaged items, most recently saved first', () => {
    const tweets = load([
      // created later but saved earlier: save order wins
      bm('1', '1884316193615890100', {
        created_at: at('2026-12-01T00:00:00Z'),
      }),
      bm('2', '1884316193615890200', {
        created_at: at('2024-01-01T00:00:00Z'),
      }),
      bm('3', '1884316193615890300', { tags: [tags.skip] }),
      storedTweet({ tweet_id: '4', category_name: 'likes', sort_index: '9' }),
    ])
    const q = triageQueue(tweets, { tags })
    expect(q.pending).toBe(2)
    expect(q.groups.map((g) => g.items.map((t) => t.id))).toEqual([
      ['2'],
      ['1'],
    ])
    expect(q.groups[0]).toMatchObject({
      key: 'tweet:2',
      saved_count: 1,
      already: null,
    })
    expect(
      triageQueue(tweets, { tags, category: 'likes' }).groups[0].items[0].id,
    ).toBe('4')
  })

  it('groups repeated saves of the same material and reuses verdicts', () => {
    const course = 'https://academy.example.com/fde'
    const tweets = load([
      bm('1', '10', { full_text: `free FDE path ${course}?utm_source=x` }),
      bm('2', '20', { full_text: `FDE course ${course}/`, tags: [tags.ref] }),
      bm('3', '30', {
        full_text: 'everyone should take this',
        quoted_tweet: { tweet_id: '1', screen_name: 'a', full_text: '…' },
      }),
      storedTweet({
        tweet_id: '4',
        category_name: 'likes',
        full_text: `liked: ${course}`,
      }),
      bm('5', '40', { full_text: 'unrelated https://other.example.com/x' }),
    ])
    const q = triageQueue(tweets, { tags })
    expect(q.pending).toBe(3)
    expect(q.groups).toHaveLength(2)
    expect(q.groups[0].items.map((t) => t.id)).toEqual(['5'])
    const course_ = q.groups[1]
    expect(course_.items.map((t) => t.id)).toEqual(['3', '1'])
    expect(course_.key).toBe('url:academy.example.com/fde')
    expect(course_.saved_count).toBe(4)
    expect(course_.already).toEqual({ tag: tags.ref, ids: ['2'] })
  })

  it('falls back to post time for mirrors without sort_index', () => {
    const tweets = load([
      bm('1', '', { created_at: at('2026-01-01T00:00:00Z') }),
      bm('2', '', { created_at: at('2026-02-01T00:00:00Z') }),
    ]).map((t) => {
      const { sort_index, ...old } = t
      return old as typeof t
    })
    expect(
      triageQueue(tweets, { tags }).groups.map((g) => g.items[0].id),
    ).toEqual(['2', '1'])
  })

  it('stops at the limit but counts everything pending', () => {
    const tweets = load(
      [1, 2, 3, 4, 5].map((n) =>
        bm(String(n), String(n), { full_text: `item ${n}` }),
      ),
    )
    const q = triageQueue(tweets, { tags, limit: 2 })
    expect(q.groups.map((g) => g.items[0].id)).toEqual(['5', '4'])
    expect(q.pending).toBe(5)
  })
})

describe('config', () => {
  it('uses default tags unless configured', () => {
    expect(triageTags()).toEqual(DEFAULT_TRIAGE_TAGS)
    updateConfig({ triage_tags: { act: 'now', skip: ' ' } })
    expect(triageTags()).toEqual({ act: 'now', ref: '参考', skip: '放过' })
  })

  it('reads goal files, flagging missing and oversized ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xmark-goals-'))
    writeFileSync(join(dir, 'goals.md'), '- FDE')
    writeFileSync(join(dir, 'big.md'), 'x'.repeat(20))
    const goals = readGoals(
      [join(dir, 'goals.md'), join(dir, 'missing.md'), join(dir, 'big.md')],
      10,
    )
    expect(goals[0]).toEqual({ file: join(dir, 'goals.md'), text: '- FDE' })
    expect(goals[1].text).toBe('')
    expect(goals[1].note).toMatch(/^unreadable:/)
    expect(goals[2]).toMatchObject({
      text: 'x'.repeat(10),
      note: 'truncated to the first 10 of 20 bytes',
    })
  })
})
