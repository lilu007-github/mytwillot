import { beforeEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@solidjs/testing-library'

import { makePost, putRaw, resetEnv } from 'utils/test-utils'
import { TWEETS_TABLE_NAME_V2 } from 'utils/db/index'
import { createFolder } from 'utils/db/folders'
import { UNSORTED_FOLDER, type Folder } from 'utils/types'
import { withDescendants } from '../libs/folder-tree'
import { initFolders } from '../stores/folders'
import { query, queryByCondition } from './query'
import dataStore from './store'

const [store, setStore] = dataStore
const shown = () => store.tweets.map((t) => t.tweet_id).sort()

beforeEach(async () => {
  window.scrollTo = vi.fn() as any
  await resetEnv('111')
  await createFolder('AI', 'bookmark')
  await createFolder('Agents', 'bookmark', 'AI')
  await createFolder('Money', 'bookmark')
  await putRaw(TWEETS_TABLE_NAME_V2, [
    makePost('111', '1', { folder: 'AI' }),
    makePost('111', '2', { folder: 'Agents' }),
    makePost('111', '3', { folder: 'Money' }),
    makePost('111', '4', {}),
  ])
  await initFolders('bookmark')
  setStore({ folder: '', tweets: [] })
})

describe('filtering by folder', () => {
  it.each([
    ['AI', ['1', '2']],
    ['Agents', ['2']],
    [UNSORTED_FOLDER, ['4']],
    ['', ['1', '2', '3', '4']],
  ])('%s', async (folder, ids) => {
    setStore('folder', folder)
    queryByCondition()
    await waitFor(() => expect(shown()).toEqual(ids))
  })

  it('drops the results of an outdated query', async () => {
    const old = query('', '', 'Money')
    const latest = query('', '', ['AI', 'Agents'])
    await old
    expect(shown()).not.toEqual(['3'])
    await latest
    expect(shown()).toEqual(['1', '2'])
  })
})

it('withDescendants survives a parent cycle', () => {
  const folders = [
    { name: 'a', parent_id: 'b' },
    { name: 'b', parent_id: 'a' },
    { name: 'c', parent_id: null },
  ] as Folder[]
  expect(withDescendants('a', folders)).toEqual(['a', 'b'])
})
