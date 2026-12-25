import type { PlanItem, ProposalPlan } from 'utils/agent-proposals'

export interface ProposalGroup {
  key: string
  /** Folder path, or the tag edits for changes that move nothing. */
  label: string
  /** Changes that can be applied. */
  items: PlanItem[]
  /** How many of them leave another folder (not Unsorted). */
  refiled: number
}

/**
 * Sort a plan into groups small enough to judge at a glance: one per target
 * folder, one per set of tag edits. `paths` maps a folder name to its path.
 * Changes that can't or needn't be applied are returned separately.
 */
export function groupPlan(
  plan: ProposalPlan,
  paths: Map<string, string>,
): { groups: ProposalGroup[]; skipped: PlanItem[] } {
  const groups = new Map<string, ProposalGroup>()
  const skipped: PlanItem[] = []
  for (const item of plan.items) {
    if (item.problem || item.noop) {
      skipped.push(item)
      continue
    }
    const to = item.folder?.to
    const label = to
      ? paths.get(to) || to
      : [
          ...item.add_tags.map((t) => `+ ${t}`),
          ...item.remove_tags.map((t) => `− ${t}`),
        ].join(', ')
    const key = `${to ? 'folder' : 'tags'}:${label}`
    const group = groups.get(key) || { key, label, items: [], refiled: 0 }
    group.items.push(item)
    if (item.folder?.from) group.refiled++
    groups.set(key, group)
  }
  return {
    groups: [...groups.values()].sort(
      (a, b) => b.items.length - a.items.length,
    ),
    skipped,
  }
}

/** Folder name → "Parent/Child" path. Folder names are unique. */
export function folderPaths(
  folders: { name: string; parent?: string | null }[],
): Map<string, string> {
  const parents = new Map(folders.map((f) => [f.name, f.parent]))
  return new Map(
    folders.map(({ name }) => {
      const path = [name]
      let parent = parents.get(name)
      while (parent && !path.includes(parent)) {
        path.unshift(parent)
        parent = parents.get(parent)
      }
      return [name, path.join('/')]
    }),
  )
}
