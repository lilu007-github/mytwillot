import { describe, expect, it } from 'vitest'

import type { Folder } from 'utils/types'
import {
  buildFolderTree,
  sortFolders,
  type FolderTreeNode,
} from './folder-tree'

const folder = (name: string, sort_order: number, parent_id?: string) =>
  ({ name, sort_order, parent_id }) as Folder

const outline = (nodes: FolderTreeNode[]): unknown[] =>
  nodes.map((n) =>
    n.children.length ? [n.folder.name, outline(n.children)] : n.folder.name,
  )

describe('sortFolders', () => {
  it('puts the fullest first at each level and catch-alls last', () => {
    const folders = [
      folder('其他', 0, 'AI'),
      folder('Tools', 1, 'AI'),
      folder('Agents', 2, 'AI'),
      folder('杂项', 3),
      folder('Money', 4),
      folder('AI', 5),
      folder('Empty B', 6),
      folder('Empty C', 7),
    ]
    const counts = { 其他: 89, Tools: 5, Agents: 9, 杂项: 200, Money: 28 }
    expect(outline(buildFolderTree(sortFolders(folders, counts)))).toEqual([
      ['AI', ['Agents', 'Tools', '其他']],
      'Money',
      'Empty B',
      'Empty C',
      '杂项',
    ])
  })

  it('only treats the whole name as a catch-all', () => {
    const folders = [folder('Misc', 0), folder('Other Worlds', 1)]
    expect(sortFolders(folders, { Misc: 9 }).map((f) => f.name)).toEqual([
      'Other Worlds',
      'Misc',
    ])
  })
})
