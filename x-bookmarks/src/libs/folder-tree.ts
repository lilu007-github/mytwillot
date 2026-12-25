import { type Folder } from 'utils/types'
import { countFor } from './counts'

/**
 * Shared folder-tree helpers for FolderPanel (sidebar) and Collections (card
 * grid). Both views must render the same hierarchy — keep the tree building
 * and count roll-up in one place so they can't drift.
 */

export interface FolderTreeNode {
  folder: Folder
  depth: number
  children: FolderTreeNode[]
}

/** Leftover folders, listed last however many items they hold. */
const CATCH_ALL =
  /^(其他|其它|其餘|其余|杂项|雜項|未分类|others?|misc|miscellaneous)$/i

/**
 * Display order among siblings: most items first (subfolders included),
 * catch-all folders last, ties in creation order.
 */
export function sortFolders(
  folders: Folder[],
  counts: Record<string, number>,
): Folder[] {
  const totals = new Map(
    folders.map((f) => [f.name, rolledCount(f.name, folders, counts)]),
  )
  const last = (f: Folder) => Number(CATCH_ALL.test(f.name.trim()))
  return [...folders].sort(
    (a, b) =>
      last(a) - last(b) ||
      totals.get(b.name)! - totals.get(a.name)! ||
      a.sort_order - b.sort_order,
  )
}

/** Same folders in the same order: lets views skip rebuilding their rows. */
export function sameFolders(a: Folder[], b: Folder[]): boolean {
  return a.length === b.length && a.every((f, i) => f === b[i])
}

/**
 * Build a nested tree from the flat parent_id list (parent_id = folder name).
 * Siblings keep the order they are given in.
 */
export function buildFolderTree(folders: Folder[]): FolderTreeNode[] {
  const byParent = new Map<string, Folder[]>()
  for (const f of folders) {
    const key = f.parent_id || '__root__'
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key)!.push(f)
  }
  const build = (parentKey: string, depth: number): FolderTreeNode[] =>
    (byParent.get(parentKey) || []).map((folder) => ({
      folder,
      depth,
      children: build(folder.name, depth + 1),
    }))
  return build('__root__', 0)
}

/** The tree as a list, each folder followed by its subfolders. */
export function flattenTree(nodes: FolderTreeNode[]): FolderTreeNode[] {
  return nodes.flatMap((n) => [n, ...flattenTree(n.children)])
}

/** Folders for a picker, in the order the sidebar shows them. */
export function folderChoices(
  folders: Folder[],
  counts: Record<string, number>,
): FolderTreeNode[] {
  return flattenTree(buildFolderTree(sortFolders(folders, counts)))
}

/** Label for an <option>, which can only be indented with text. */
export function optionLabel(node: FolderTreeNode): string {
  return '\u00a0'.repeat(node.depth * 4) + node.folder.name
}

/** A folder's name followed by the names of all its descendants. */
export function withDescendants(name: string, folders: Folder[]): string[] {
  const names = new Set([name])
  // A Set iterates over names added while looping, and skips repeats.
  for (const parent of names) {
    for (const f of folders) if (f.parent_id === parent) names.add(f.name)
  }
  return [...names]
}

/**
 * Roll a folder's own count up with all of its descendants' counts so a
 * parent folder reflects everything filed under it.
 */
export function rolledCount(
  name: string,
  folders: Folder[],
  counts: Record<string, number>,
): number {
  let total = countFor(counts, name)
  for (const f of folders) {
    if (f.parent_id === name) total += rolledCount(f.name, folders, counts)
  }
  return total
}
