import { For, Show, createMemo, createSignal, untrack } from 'solid-js'

import { folderChoices, optionLabel } from '../libs/folder-tree'
import { IconFolderMove } from './Icons'
import { folderState, moveTweetToFolder } from '../stores/folders'

export default function FolderSelect(props) {
  const [isSelectVisible, setIsSelectVisible] = createSignal(false)
  const tweet = createMemo(() =>
    typeof props.tweet === 'function' ? props.tweet() : props.tweet,
  )

  return (
    <>
      <Show when={folderState.folders.length}>
        <Show
          when={tweet().folder}
          fallback={
            <span
              class={`${isSelectVisible() ? 'hidden' : ''}`}
              onClick={() => setIsSelectVisible(true)}
            >
              <IconFolderMove />
            </span>
          }
        >
          <span
            class={`me-2 rounded bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:bg-green-900 dark:text-green-300 ${isSelectVisible() ? 'hidden' : ''}`}
            onClick={() => setIsSelectVisible(true)}
          >
            {tweet().folder}
          </span>
        </Show>

        <Show when={isSelectVisible()}>
          <select
            class={`rounded-lg border border-gray-300 bg-gray-50 text-sm text-gray-900 focus:border-blue-500 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:placeholder-gray-400 dark:focus:border-blue-500 dark:focus:ring-blue-500`}
            onchange={async (e) => {
              const folder = e.target.value
              if (folder) {
                await moveTweetToFolder(folder, tweet())
              }
              setIsSelectVisible(false)
            }}
          >
            <option value="">Choose a folder</option>
            {/* Untracked: the order must not change while the list is open. */}
            <For
              each={untrack(() =>
                folderChoices(folderState.folders, folderState.folderCounts),
              )}
            >
              {(node) => (
                <option
                  selected={node.folder.name === tweet().folder}
                  value={node.folder.name}
                >
                  {optionLabel(node)}
                </option>
              )}
            </For>
          </select>
        </Show>
      </Show>
    </>
  )
}
