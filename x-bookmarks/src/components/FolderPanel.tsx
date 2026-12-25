import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js'
import { Portal } from 'solid-js/web'

import { type EntityScope, UNSORTED_FOLDER } from 'utils/types'
import {
  folderState,
  folderError,
  createFolder,
  deleteFolder,
  renameFolder,
  setFolderParent,
  setActiveFolder,
} from '../stores/folders'
import {
  buildFolderTree,
  type FolderTreeNode as TreeNode,
} from '../libs/folder-tree'
import { countFor } from '../libs/counts'
import { IconFolders, IconTrash } from './Icons'

interface FolderPanelProps {
  scope: EntityScope
  unsortedCount: number
  isOpen: boolean
  onToggle: () => void
}

export default function FolderPanel(props: FolderPanelProps) {
  const [newFolderName, setNewFolderName] = createSignal('')
  const [editingFolder, setEditingFolder] = createSignal<string | null>(null)
  const [editName, setEditName] = createSignal('')
  // The last move, until undone, dismissed or made stale by another change.
  const [lastMove, setLastMove] = createSignal<{
    name: string
    from: string | null
    to: string | null
  } | null>(null)
  const [confirmingDelete, setConfirmingDelete] = createSignal<string | null>(
    null,
  )

  createEffect(
    on(
      () => props.scope,
      () => {
        setLastMove(null)
        setConfirmingDelete(null)
      },
    ),
  )

  // Build a nested tree from the flat parent_id list.
  const tree = createMemo<TreeNode[]>(() =>
    buildFolderTree(folderState.folders),
  )

  const handleCreate = async (e: Event) => {
    e.preventDefault()
    const name = newFolderName().trim()
    if (!name) return
    try {
      await createFolder(name)
      setNewFolderName('')
    } catch {
      // surfaced via folderError
    }
  }

  const handleDelete = async (name: string) => {
    setConfirmingDelete(null)
    setLastMove(null)
    try {
      await deleteFolder(name)
    } catch {
      // surfaced via folderError
    }
  }

  const handleRenameStart = (name: string, e: Event) => {
    e.stopPropagation()
    setEditingFolder(name)
    setEditName(name)
  }

  const handleRenameSubmit = async (oldName: string) => {
    const newName = editName().trim()
    setEditingFolder(null)
    if (!newName || newName === oldName) return
    setLastMove(null)
    setConfirmingDelete(null)
    try {
      await renameFolder(oldName, newName)
    } catch {
      // surfaced via folderError
    }
  }

  const handleFolderClick = (name: string) => {
    setActiveFolder(folderState.activeFolder === name ? null : name)
  }

  const handleReparent = async (name: string, parent: string) => {
    const from =
      folderState.folders.find((f) => f.name === name)?.parent_id || null
    const to = parent || null
    if (from === to) return
    setLastMove(null)
    try {
      await setFolderParent(name, to)
      setLastMove({ name, from, to })
    } catch {
      // surfaced via folderError
    }
  }

  const handleUndoMove = async () => {
    const move = lastMove()
    if (!move) return
    setLastMove(null)
    try {
      await setFolderParent(move.name, move.from)
    } catch {
      // surfaced via folderError
    }
  }

  const deleteEffects = (name: string) => {
    const items = countFor(folderState.folderCounts, name)
    const subfolders = folderState.folders.filter(
      (f) => f.parent_id === name,
    ).length
    const noun = props.scope === 'user' ? 'user' : 'bookmark'
    const effects = [
      items === 1
        ? `1 ${noun} becomes unsorted`
        : `${items} ${noun}s become unsorted`,
    ]
    if (subfolders) {
      effects.push(
        subfolders === 1
          ? '1 subfolder moves up a level'
          : `${subfolders} subfolders move up a level`,
      )
    }
    return `${effects.join(', ')}. This can't be undone.`
  }

  // A node cannot be moved under itself or its own descendants.
  const descendantsOf = (name: string): Set<string> => {
    const out = new Set<string>()
    const walk = (n: string) => {
      for (const f of folderState.folders) {
        if (f.parent_id === n && !out.has(f.name)) {
          out.add(f.name)
          walk(f.name)
        }
      }
    }
    walk(name)
    return out
  }

  const renderNode = (node: TreeNode) => {
    const folder = node.folder
    const forbidden = createMemo(() => {
      const set = descendantsOf(folder.name)
      set.add(folder.name)
      return set
    })
    return (
      <li class="select-none">
        <Show
          when={editingFolder() !== folder.name}
          fallback={
            <div
              class="flex w-full items-center p-1"
              style={{ 'padding-left': `${1.75 + node.depth * 1}rem` }}
            >
              <input
                type="text"
                class="w-full rounded border border-gray-300 px-1 text-sm dark:border-gray-600 dark:bg-gray-800"
                value={editName()}
                onInput={(e) => setEditName(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleRenameSubmit(folder.name)
                  if (e.key === 'Escape') setEditingFolder(null)
                }}
                onBlur={() => handleRenameSubmit(folder.name)}
                autofocus
              />
            </div>
          }
        >
          <div
            class={`group flex w-full cursor-pointer items-center rounded-lg p-1 transition duration-75 ${
              folderState.activeFolder === folder.name
                ? 'bg-blue-50 text-blue-500 dark:bg-blue-900/20'
                : ''
            }`}
            style={{ 'padding-left': `${1.75 + node.depth * 1}rem` }}
            onClick={() => handleFolderClick(folder.name)}
            onDblClick={(e) => handleRenameStart(folder.name, e)}
          >
            <span class="truncate">{folder.name}</span>
            <div class="ml-2 hidden flex-1 items-center justify-end gap-2 group-hover:flex">
              <select
                class="max-w-[6rem] rounded border border-gray-300 bg-white text-xs dark:border-gray-600 dark:bg-gray-800"
                title="Move under…"
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  handleReparent(folder.name, e.currentTarget.value)
                }}
              >
                <option value="" selected={!folder.parent_id}>
                  (top level)
                </option>
                <For
                  each={folderState.folders.filter(
                    (f) => !forbidden().has(f.name),
                  )}
                >
                  {(f) => (
                    <option
                      value={f.name}
                      selected={folder.parent_id === f.name}
                    >
                      {f.name}
                    </option>
                  )}
                </For>
              </select>
              <button
                type="button"
                title="Delete folder…"
                onClick={(e) => {
                  e.stopPropagation()
                  setConfirmingDelete(folder.name)
                }}
              >
                <IconTrash />
              </button>
            </div>
            <span class="mr-1 flex-1 items-center text-right text-xs font-medium opacity-60 group-hover:hidden">
              {countFor(folderState.folderCounts, folder.name)}
            </span>
          </div>
        </Show>
        <Show when={confirmingDelete() === folder.name}>
          <div
            role="group"
            aria-label={`Delete ${folder.name}?`}
            class="my-1 ml-7 rounded border border-red-300 p-2 text-xs dark:border-red-800"
          >
            <p class="break-words">
              Delete “{folder.name}”? {deleteEffects(folder.name)}
            </p>
            <div class="mt-2 flex gap-2">
              <button
                type="button"
                class="rounded bg-red-600 px-2 py-1 text-white hover:bg-red-700"
                onClick={() => handleDelete(folder.name)}
              >
                Delete
              </button>
              <button
                type="button"
                class="rounded border border-gray-300 px-2 py-1 hover:bg-gray-100 dark:border-gray-600 dark:hover:bg-gray-700"
                onClick={() => setConfirmingDelete(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </Show>
        <Show when={node.children.length > 0}>
          <ul class="space-y-1">
            <For each={node.children}>{(child) => renderNode(child)}</For>
          </ul>
        </Show>
      </li>
    )
  }

  return (
    <div>
      <button
        class="flex w-full items-center rounded-lg p-2 transition duration-75 hover:bg-gray-100 dark:hover:bg-gray-700"
        onClick={props.onToggle}
      >
        <IconFolders />
        <span class="ms-3 flex-1 whitespace-nowrap text-left">Folders</span>
        <svg
          class={`ms-2 h-4 w-4 shrink-0 transition-transform duration-200 ${props.isOpen ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          stroke-width="2"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M19 9l-7 7-7-7"
          />
        </svg>
      </button>
      <Show when={props.isOpen}>
        <div class="space-y-1 py-1 text-base">
          {/* Unsorted entry */}
          <div
            class={`flex w-full cursor-pointer items-center rounded-lg p-1 pl-11 transition duration-75 ${
              folderState.activeFolder === UNSORTED_FOLDER
                ? 'bg-blue-50 text-blue-500 dark:bg-blue-900/20'
                : ''
            }`}
            onClick={() =>
              setActiveFolder(
                folderState.activeFolder === UNSORTED_FOLDER
                  ? null
                  : UNSORTED_FOLDER,
              )
            }
          >
            Unsorted
            <span class="mr-1 flex-1 items-center text-right text-xs font-medium opacity-60">
              {props.unsortedCount}
            </span>
          </div>

          {/* Folder tree */}
          <ul class="space-y-1">
            <For each={tree()}>{(node) => renderNode(node)}</For>
          </ul>

          {/* Create folder form */}
          <form
            class="flex w-full items-center p-1 pl-11"
            onSubmit={handleCreate}
          >
            <input
              type="text"
              class="w-full rounded border border-gray-300 px-2 py-1 text-sm placeholder-gray-400 dark:border-gray-600 dark:bg-gray-800 dark:placeholder-gray-500"
              placeholder="New folder..."
              value={newFolderName()}
              onInput={(e) => setNewFolderName(e.currentTarget.value)}
            />
          </form>

          {/* Error display */}
          <Show when={folderError()}>
            <div class="px-11 text-xs text-red-500">{folderError()}</div>
          </Show>
        </div>
      </Show>
      {/* Outside the sidebar: a moved folder can land off screen. */}
      <Show when={lastMove()}>
        {(move) => (
          <Portal>
            <div
              role="status"
              class="fixed bottom-4 left-4 z-50 flex max-w-sm items-center gap-3 rounded-lg bg-gray-800 px-4 py-3 text-sm text-white shadow-lg dark:bg-gray-700"
            >
              <span class="min-w-0 break-words">
                Moved “{move().name}”{' '}
                {move().to ? `into “${move().to}”` : 'to the top level'}
              </span>
              <button
                type="button"
                class="font-medium text-blue-300 hover:underline"
                onClick={handleUndoMove}
              >
                Undo
              </button>
              <button
                type="button"
                aria-label="Dismiss"
                class="opacity-60 hover:opacity-100"
                onClick={() => setLastMove(null)}
              >
                ✕
              </button>
            </div>
          </Portal>
        )}
      </Show>
    </div>
  )
}
