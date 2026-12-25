interface ConfirmDeleteProps {
  name: string
  /** What deleting it does, e.g. "3 bookmarks become unsorted." */
  effects: string
  onConfirm: () => void
  onCancel: () => void
}

/** Inline "are you sure" shown under a sidebar row. */
export default function ConfirmDelete(props: ConfirmDeleteProps) {
  return (
    <div
      role="group"
      aria-label={`Delete ${props.name}?`}
      class="my-1 ml-7 rounded border border-red-300 p-2 text-xs dark:border-red-800"
    >
      <p class="break-words">
        Delete “{props.name}”? {props.effects} This can't be undone.
      </p>
      <div class="mt-2 flex gap-2">
        <button
          type="button"
          class="rounded bg-red-600 px-2 py-1 text-white hover:bg-red-700"
          onClick={() => props.onConfirm()}
        >
          Delete
        </button>
        <button
          type="button"
          class="rounded border border-gray-300 px-2 py-1 hover:bg-gray-100 dark:border-gray-600 dark:hover:bg-gray-700"
          onClick={() => props.onCancel()}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
