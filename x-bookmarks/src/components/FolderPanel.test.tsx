import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@solidjs/testing-library'

import { makePost, putRaw, resetEnv } from 'utils/test-utils'
import { TWEETS_TABLE_NAME_V2 } from 'utils/db/index'
import { createFolder, getFoldersByScope } from 'utils/db/folders'
import { UNSORTED_FOLDER } from 'utils/types'
import {
  folderState,
  initFolders,
  refreshFolderCounts,
  setActiveFolder,
} from '../stores/folders'
import FolderPanel from './FolderPanel'

const parents = async () =>
  Object.fromEntries(
    (await getFoldersByScope('bookmark')).map((f) => [
      f.name,
      f.parent_id || null,
    ]),
  )

/** The folder's own row, not its children's. */
function row(name: string) {
  const label = [...document.querySelectorAll('li span.truncate')].find(
    (el) => el.textContent === name,
  )!
  return label.parentElement!
}

function move(name: string, parent: string) {
  const select = row(name).querySelector('select')!
  fireEvent.change(select, { target: { value: parent } })
}

beforeEach(async () => {
  localStorage.clear()
  await resetEnv('111')
  await createFolder('AI', 'bookmark')
  await createFolder('Money', 'bookmark')
  await createFolder('Agents', 'bookmark', 'AI')
  await putRaw(TWEETS_TABLE_NAME_V2, [
    makePost('111', '1', { folder: 'AI' }),
    makePost('111', '2', { folder: 'AI' }),
    makePost('111', '3', { folder: 'Agents' }),
  ])
  await initFolders('bookmark')
  render(() => (
    <FolderPanel
      scope="bookmark"
      unsortedCount={0}
      isOpen={true}
      onToggle={() => {}}
    />
  ))
})

afterEach(() => cleanup())

describe('moving a folder', () => {
  it('can be undone, back to the top level or the old parent', async () => {
    move('AI', 'Money')
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Moved “AI” into “Money”',
      ),
    )
    expect(await parents()).toEqual({ AI: 'Money', Money: null, Agents: 'AI' })
    fireEvent.click(screen.getByText('Undo'))
    await waitFor(async () =>
      expect(await parents()).toEqual({ AI: null, Money: null, Agents: 'AI' }),
    )
    expect(screen.queryByRole('status')).toBeNull()

    move('Agents', '')
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Moved “Agents” to the top level',
      ),
    )
    fireEvent.click(screen.getByText('Undo'))
    await waitFor(async () => expect((await parents()).Agents).toBe('AI'))
  })
})

describe('deleting a folder', () => {
  it('says what will happen and deletes only after confirming', async () => {
    const trash = () => row('AI').querySelector('[title="Delete folder…"]')!
    fireEvent.click(trash())
    const confirm = screen.getByRole('group', { name: 'Delete AI?' })
    expect(confirm.textContent).toContain(
      '2 bookmarks become unsorted, 1 subfolder moves up a level.',
    )
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByRole('group')).toBeNull()
    expect(Object.keys(await parents())).toContain('AI')

    fireEvent.click(trash())
    fireEvent.click(screen.getByText('Delete'))
    await waitFor(async () =>
      expect(await parents()).toEqual({ Money: null, Agents: null }),
    )
    // The subfolder stays visible in the sidebar, now at the top level.
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('li span.truncate')].map(
          (el) => el.textContent,
        ),
      ).toEqual(['Agents', 'Money']),
    )
  })
})

describe('clicking a folder', () => {
  it('filters in place, or opens it elsewhere when onOpen is given', () => {
    fireEvent.click(row('Money'))
    expect(folderState.activeFolder).toBe('Money')
    fireEvent.click(row('Money'))
    expect(folderState.activeFolder).toBeNull()

    cleanup()
    const opened: string[] = []
    render(() => (
      <FolderPanel
        scope="bookmark"
        unsortedCount={0}
        isOpen={true}
        onToggle={() => {}}
        onOpen={(name) => opened.push(name)}
      />
    ))
    fireEvent.click(row('Money'))
    fireEvent.click(screen.getByText('Unsorted'))
    expect(opened).toEqual(['Money', UNSORTED_FOLDER])
    expect(folderState.activeFolder).toBeNull()
  })
})

describe('folder counts', () => {
  it('include subfolders, like the Collections page', () => {
    cleanup()
    const count = (name: string) =>
      row(name).querySelector('span.text-right')!.textContent
    render(() => (
      <FolderPanel
        scope="bookmark"
        unsortedCount={0}
        isOpen={true}
        onToggle={() => {}}
      />
    ))
    expect([count('AI'), count('Agents'), count('Money')]).toEqual([
      '3',
      '1',
      '0',
    ])
  })
})

describe('folder order', () => {
  const shown = () =>
    [...document.querySelectorAll('li span.truncate')].map((e) => e.textContent)

  it('follows counts, but holds still while renaming', async () => {
    expect(shown()).toEqual(['AI', 'Agents', 'Money'])
    fireEvent.dblClick(row('Agents'))
    const input = document.querySelector('li input')!
    await putRaw(
      TWEETS_TABLE_NAME_V2,
      ['4', '5', '6', '7'].map((id) =>
        makePost('111', id, { folder: 'Money' }),
      ),
    )
    await refreshFolderCounts()
    expect(document.querySelector('li input')).toBe(input)
    expect(shown()).toEqual(['AI', 'Money'])

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(shown()).toEqual(['Money', 'AI', 'Agents'])
  })
})

describe('collapsing a folder', () => {
  const names = () =>
    [...document.querySelectorAll('li span.truncate')].map(
      (el) => el.textContent,
    )
  const panel = () =>
    render(() => (
      <FolderPanel
        scope="bookmark"
        unsortedCount={0}
        isOpen={true}
        onToggle={() => {}}
      />
    ))

  it('hides subfolders without filtering, and is remembered', () => {
    setActiveFolder(null)
    expect(names()).toEqual(['AI', 'Agents', 'Money'])
    // Only folders with subfolders get an arrow.
    expect(screen.queryByLabelText('Collapse Money')).toBeNull()

    fireEvent.click(screen.getByLabelText('Collapse AI'))
    expect(names()).toEqual(['AI', 'Money'])
    expect(folderState.activeFolder).toBeNull()
    expect(row('AI').textContent).toContain('3')

    cleanup()
    panel()
    expect(names()).toEqual(['AI', 'Money'])
    fireEvent.click(screen.getByLabelText('Expand AI'))
    expect(names()).toEqual(['AI', 'Agents', 'Money'])
  })

  it('unfolds to show a folder that is opened or moved into it', async () => {
    fireEvent.click(screen.getByLabelText('Collapse AI'))
    setActiveFolder('Agents')
    expect(names()).toContain('Agents')
    setActiveFolder(null)

    fireEvent.click(screen.getByLabelText('Collapse AI'))
    move('Money', 'AI')
    await waitFor(() =>
      expect(names().sort()).toEqual(['AI', 'Agents', 'Money']),
    )
  })
})
