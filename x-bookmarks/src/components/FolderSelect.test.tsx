import { afterEach, beforeEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'

import { makePost, putRaw, resetEnv } from 'utils/test-utils'
import { TWEETS_TABLE_NAME_V2 } from 'utils/db/index'
import { createFolder } from 'utils/db/folders'
import MoveToFolderDialog from '../options/grid/MoveToFolderDialog'
import { initFolders } from '../stores/folders'
import FolderSelect from './FolderSelect'

beforeEach(async () => {
  await resetEnv('111')
  for (const [name, parent] of [
    ['杂项', null],
    ['Money', null],
    ['AI', null],
    ['其他', 'AI'],
    ['Agents', 'AI'],
  ]) {
    await createFolder(name!, 'bookmark', parent)
  }
  await putRaw(
    TWEETS_TABLE_NAME_V2,
    ['其他', '其他', 'Agents', 'Money', '杂项', '杂项', '杂项', '杂项'].map(
      (folder, i) => makePost('111', String(i), { folder }),
    ),
  )
  await initFolders('bookmark')
})

afterEach(() => cleanup())

const ORDER = ['AI', 'Agents', '其他', 'Money', '杂项']

it('lists folders in sidebar order, subfolders indented', () => {
  const tweet = makePost('111', '1', { folder: 'Agents' })
  render(() => <FolderSelect tweet={tweet} />)
  fireEvent.click(screen.getByText('Agents'))
  const select = document.querySelector('select')!
  const options = [...select.options].slice(1)
  expect(options.map((o) => o.value)).toEqual(ORDER)
  expect(options.map((o) => /^\u00a0/.test(o.textContent!))).toEqual([
    false,
    true,
    true,
    false,
    false,
  ])
  expect(select.value).toBe('Agents')
})

it('uses the same order in the bulk move dialog', () => {
  render(() => (
    <MoveToFolderDialog
      open={true}
      selectedIds={['1']}
      onOpenChange={() => {}}
      onComplete={() => {}}
    />
  ))
  expect(
    [...document.querySelectorAll('li button')].map((b) => b.textContent),
  ).toEqual(ORDER)
})
