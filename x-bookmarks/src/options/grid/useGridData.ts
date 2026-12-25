import { createEffect, on } from 'solid-js'

import { findUsers, type StoredUser } from 'utils/db/users'
import { type Folder, UNSORTED_FOLDER } from 'utils/types'
import {
  gridState,
  setUsers,
  setTotalCount,
  setIsLoading,
  setError,
  setPage,
} from './gridStore'
import { sortUsers } from './gridLogic'
import { folderState } from '~/stores/folders'
import { withDescendants } from '~/libs/folder-tree'

/**
 * Apply folder filtering to a list of users based on the active folder selection.
 * - null: no filter (show all)
 * - UNSORTED_FOLDER: show users with no folder assigned
 * - folder name: show users assigned to that folder or its subfolders
 */
export function filterByFolder(
  users: StoredUser[],
  activeFolder: string | null,
  folders: Folder[] = [],
): StoredUser[] {
  if (activeFolder === null) return users
  if (activeFolder === UNSORTED_FOLDER) {
    return users.filter((u) => !u.folder)
  }
  const names = withDescendants(activeFolder, folders)
  return users.filter((u) => names.includes(u.folder))
}

function toStoredRelationship(relationship: 'followers' | 'following') {
  return relationship === 'followers' ? 'follower' : 'following'
}

export function useGridData(): void {
  // Reset pagination to page 1 when folder filter changes
  createEffect(
    on(
      () => folderState.activeFolder,
      () => {
        setPage(1)
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => [
        gridState.relationship,
        gridState.keyword,
        gridState.page,
        gridState.pageSize,
        gridState.sort,
        gridState.dataVersion,
        folderState.activeFolder,
        folderState.folders,
      ],
      async () => {
        setIsLoading(true)
        setError(null)

        try {
          const allUsers = await findUsers(
            toStoredRelationship(gridState.relationship),
            gridState.keyword,
            Number.MAX_SAFE_INTEGER,
            0,
          )

          const filtered = filterByFolder(
            allUsers,
            folderState.activeFolder,
            folderState.folders,
          )
          const sorted = sortUsers(filtered, gridState.sort)
          const { page, pageSize } = gridState
          const start = (page - 1) * pageSize
          const pageSlice = sorted.slice(start, start + pageSize)

          setTotalCount(sorted.length)
          setUsers(pageSlice)
          setIsLoading(false)
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'Failed to load user data'
          setError(message)
          setIsLoading(false)
        }
      },
    ),
  )
}
