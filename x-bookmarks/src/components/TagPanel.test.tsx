import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@solidjs/testing-library'

import { getAllRaw, makePost, putRaw, resetEnv } from 'utils/test-utils'
import { TWEETS_TABLE_NAME_V2 } from 'utils/db/index'
import { createTag, getTags } from 'utils/db/tags'
import dataStore from '../options/store'
import { initTags } from '../stores/tags'
import TagPanel from './TagPanel'

const names = async () => (await getTags()).map((t) => t.name).sort()

beforeEach(async () => {
  await resetEnv('111')
  await createTag('later')
  await createTag('now')
  await putRaw(TWEETS_TABLE_NAME_V2, [
    makePost('111', '1', { tags: ['now', 'later'] }),
    makePost('111', '2', { tags: ['now'] }),
  ])
  await initTags()
  render(() => <TagPanel isOpen={true} onToggle={() => {}} />)
})

afterEach(() => {
  cleanup()
  dataStore[1]('tag', '')
})

describe('deleting a tag', () => {
  const askDelete = (name: string) => {
    const row = screen.getByText(name).closest('li')!
    fireEvent.click(row.querySelector('[title="Delete tag…"]')!)
  }

  it('says what will happen and deletes only after confirming', async () => {
    askDelete('now')
    expect(
      screen.getByRole('group', { name: 'Delete now?' }).textContent,
    ).toContain('2 saved items lose it.')
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByRole('group')).toBeNull()
    expect(await names()).toEqual(['later', 'now'])

    askDelete('now')
    fireEvent.click(screen.getByText('Delete'))
    await waitFor(() => expect(screen.queryByText('now')).toBeNull())
    expect(await names()).toEqual(['later'])
    const posts = await getAllRaw(TWEETS_TABLE_NAME_V2)
    expect(posts.map((p: any) => p.tags)).toEqual([['later'], []])
  })

  it('clears the filter when the filtered tag is deleted', async () => {
    const [store, setStore] = dataStore
    setStore('tag', 'now')
    askDelete('later')
    fireEvent.click(screen.getByText('Delete'))
    await waitFor(() => expect(screen.queryByText('later')).toBeNull())
    expect(store.tag).toBe('now')

    askDelete('now')
    fireEvent.click(screen.getByText('Delete'))
    await waitFor(() => expect(store.tag).toBe(''))
  })
})
