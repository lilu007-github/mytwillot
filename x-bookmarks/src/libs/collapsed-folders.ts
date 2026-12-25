import { createSignal } from 'solid-js'

import type { EntityScope } from 'utils/types'

const KEY = 'collapsedFolders'
const id = (scope: EntityScope, name: string) => `${scope}:${name}`

function load(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]')
    return new Set(Array.isArray(saved) ? saved : [])
  } catch {
    return new Set()
  }
}

/** Which folders are folded up in the sidebar; remembered across reloads. */
export function createCollapsedFolders(scope: () => EntityScope) {
  const [collapsed, setCollapsed] = createSignal(load())

  const save = (next: Set<string>) => {
    setCollapsed(next)
    localStorage.setItem(KEY, JSON.stringify([...next]))
  }

  return {
    isCollapsed: (name: string) => collapsed().has(id(scope(), name)),
    toggle(name: string) {
      const next = new Set(collapsed())
      const key = id(scope(), name)
      if (!next.delete(key)) next.add(key)
      save(next)
    },
    expand(names: string[]) {
      const next = new Set(collapsed())
      for (const name of names) next.delete(id(scope(), name))
      if (next.size < collapsed().size) save(next)
    },
    rename(from: string, to: string) {
      const next = new Set(collapsed())
      if (!next.delete(id(scope(), from))) return
      next.add(id(scope(), to))
      save(next)
    },
  }
}
