import { createEffect, createSignal, For, onMount, Show } from 'solid-js'
import type {
  AgentProposal,
  PlanItem,
  ProposalPlan,
} from 'utils/agent-proposals'

import { ensurePermission, isVaultSyncSupported } from '../libs/vault'
import { autoMirror, getMirrorHandle } from '../libs/agent-mirror'
import {
  applyPlan,
  listPendingProposals,
  loadPlan,
  planFolderPaths,
  removeProposal,
  undoApply,
  type PendingProposal,
  type UndoRecord,
} from '../libs/agent-proposals'
import {
  groupPlan,
  UNSURE_KEY,
  type ProposalGroup,
} from '../libs/proposal-groups'
import { initFolders } from '../stores/folders'
import { initTags } from '../stores/tags'

interface Review {
  name: string
  proposal: AgentProposal
  plan: ProposalPlan
  groups: ProposalGroup[]
  skipped: PlanItem[]
  /** Folder name → path. */
  paths: Map<string, string>
}

// Module level: undo stays available while browsing other pages to look at
// the result, until the next apply or a page reload.
const [lastApplied, setLastApplied] = createSignal<UndoRecord | null>(null)

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)

/**
 * Folder / tag changes proposed by an agent (`xmark propose`, MCP
 * `propose_changes`), queued in the mirror folder. The user reviews
 * them by target folder and applies only what they leave ticked.
 */
export default function AgentProposals() {
  const [connected, setConnected] = createSignal(false)
  const [needsAccess, setNeedsAccess] = createSignal(false)
  const [pending, setPending] = createSignal<PendingProposal[]>([])
  const [review, setReview] = createSignal<Review | null>(null)
  const [selected, setSelected] = createSignal<Set<number>>(new Set())
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set())
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<string | null>(null)
  const [error, setError] = createSignal<string | null>(null)

  let handle: any = null

  const refresh = async (request = false) => {
    setError(null)
    if (!handle) return
    try {
      const perm = await ensurePermission(handle, request)
      setNeedsAccess(perm !== 'granted')
      if (perm !== 'granted') return
      setPending(await listPendingProposals(handle))
    } catch (e: any) {
      setError(e?.message || 'Could not read proposals')
    }
  }

  onMount(async () => {
    if (!isVaultSyncSupported()) return
    handle = await getMirrorHandle().catch(() => null)
    setConnected(!!handle)
    await refresh()
  })

  const open = async (p: PendingProposal) => {
    setMessage(null)
    setError(null)
    try {
      const plan = await loadPlan(p.proposal!)
      const paths = await planFolderPaths(plan)
      const { groups, skipped } = groupPlan(plan, paths)
      setExpanded(new Set([UNSURE_KEY]))
      setReview({
        name: p.name,
        proposal: p.proposal!,
        plan,
        paths,
        groups,
        skipped,
      })
      setSelected(allOf(groups))
    } catch (e: any) {
      setError(e?.message || 'Could not load proposal')
    }
  }

  const allOf = (groups: ProposalGroup[]) =>
    new Set(groups.flatMap((g) => g.items.map((i) => i.index)))

  const countSelected = (g: ProposalGroup) =>
    g.items.filter((i) => selected().has(i.index)).length

  const toggleGroup = (g: ProposalGroup) => {
    const next = new Set(selected())
    const on = countSelected(g) < g.items.length
    for (const i of g.items) on ? next.add(i.index) : next.delete(i.index)
    setSelected(next)
  }

  const toggleExpanded = (key: string) => {
    const next = new Set(expanded())
    if (!next.delete(key)) next.add(key)
    setExpanded(next)
  }

  const toggle = (index: number) => {
    const next = new Set(selected())
    if (next.has(index)) next.delete(index)
    else next.add(index)
    setSelected(next)
  }

  const dismiss = async (name: string) => {
    setBusy(true)
    try {
      await removeProposal(handle, name)
      if (review()?.name === name) setReview(null)
      await refresh()
    } catch (e: any) {
      setError(e?.message || 'Could not remove proposal')
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    const r = review()
    if (!r) return
    setBusy(true)
    setError(null)
    try {
      const res = await applyPlan(r.plan, selected())
      setLastApplied(res.undo)
      await removeProposal(handle, r.name)
      setReview(null)
      setMessage(
        `Applied "${r.proposal.title}": moved ${res.moved}, retagged ${res.retagged}, ` +
          `created ${res.folders} folder(s) and ${res.tags} tag(s).`,
      )
      await reload()
    } catch (e: any) {
      setError(e?.message || 'Apply failed')
    } finally {
      setBusy(false)
    }
  }

  const undo = async () => {
    const record = lastApplied()
    if (!record) return
    setBusy(true)
    setError(null)
    try {
      const { restored, kept } = await undoApply(record)
      setLastApplied(null)
      setMessage(
        `Undone: ${restored} item(s) are back as they were.` +
          (kept ? ` ${kept} changed since then and were left alone.` : ''),
      )
      await reload()
    } catch (e: any) {
      setError(e?.message || 'Undo failed')
    } finally {
      setBusy(false)
    }
  }

  const reload = async () => {
    await Promise.all([initFolders('bookmark'), initTags()])
    await refresh()
    // Let agents see the result right away.
    autoMirror()
  }

  const renderItem = (item: PlanItem) => {
    const disabled = !!item.problem || item.noop
    return (
      <label
        class="flex cursor-pointer gap-3 p-2"
        classList={{ 'opacity-50': disabled }}
      >
        <input
          type="checkbox"
          class="mt-1"
          checked={selected().has(item.index)}
          disabled={disabled}
          onChange={() => toggle(item.index)}
        />
        <div class="min-w-0 flex-1">
          <div class="truncate text-gray-700 dark:text-gray-200">
            <Show when={item.screen_name}>
              <span class="text-gray-400">@{item.screen_name}: </span>
            </Show>
            {clip(item.text, 160) || item.tweet_id}
          </div>
          <div class="flex flex-wrap gap-x-3 text-xs">
            <Show when={item.unsure && item.folder}>
              <span>
                → {review()?.paths.get(item.folder!.to) || item.folder!.to}
              </span>
            </Show>
            <Show when={item.folder?.from}>
              <span class="text-amber-600">from {item.folder!.from}</span>
            </Show>
            <Show when={item.add_tags.length}>
              <span class="text-green-600">+ {item.add_tags.join(', ')}</span>
            </Show>
            <Show when={item.remove_tags.length}>
              <span class="text-red-500">− {item.remove_tags.join(', ')}</span>
            </Show>
            <Show when={item.reason}>
              <span class="text-gray-400">{item.reason}</span>
            </Show>
            <Show when={item.problem}>
              <span class="text-amber-600">{item.problem}</span>
            </Show>
            <Show when={item.noop && !item.problem}>
              <span class="text-gray-400">Already applied</span>
            </Show>
          </div>
        </div>
      </label>
    )
  }

  return (
    <Show when={connected()}>
      <div class="mb-4 rounded-md border border-gray-200 p-4 dark:border-gray-700">
        <div class="flex items-center justify-between border-b pb-4 pt-2 dark:border-gray-600">
          <span class="text-lg font-bold text-gray-900 dark:text-white">
            Agent proposals
            <Show when={pending().length}>
              <span class="ml-2 rounded-full bg-blue-600 px-2 py-0.5 text-xs text-white">
                {pending().length}
              </span>
            </Show>
          </span>
          <button
            type="button"
            class="text-sm text-blue-600 hover:underline disabled:opacity-60"
            onClick={() => refresh(true)}
            disabled={busy()}
          >
            Check again
          </button>
        </div>

        <div class="p-4 text-sm">
          <p class="mb-3 text-gray-500">
            Folder and tag changes suggested by an AI agent (for example
            Claude's <code>organize</code> prompt). Nothing changes until you
            apply it here.
          </p>

          <Show when={needsAccess()}>
            <p class="mb-3 text-amber-600">
              Folder access needed — click “Check again” to allow it.
            </p>
          </Show>
          <Show when={!needsAccess() && !pending().length && !review()}>
            <p class="text-gray-400">No pending proposals.</p>
          </Show>

          <Show when={!review()}>
            <For each={pending()}>
              {(p) => (
                <div class="mb-2 flex items-start justify-between gap-3 rounded border border-gray-200 p-3 dark:border-gray-700">
                  <Show
                    when={p.proposal}
                    fallback={
                      <div class="text-red-500">
                        {p.name}: {clip(p.error || '', 300)}
                      </div>
                    }
                  >
                    <div>
                      <div class="font-medium text-gray-900 dark:text-white">
                        {p.proposal!.title}
                      </div>
                      <div class="text-xs text-gray-500">
                        {new Date(p.proposal!.created_at).toLocaleString()} ·{' '}
                        {p.proposal!.changes.length} changes
                        <Show when={p.proposal!.folders.length}>
                          {' '}
                          · {p.proposal!.folders.length} new folders
                        </Show>
                      </div>
                      <Show when={p.proposal!.summary}>
                        <div class="mt-1 text-gray-600 dark:text-gray-300">
                          {p.proposal!.summary}
                        </div>
                      </Show>
                    </div>
                  </Show>
                  <div class="flex shrink-0 gap-3">
                    <Show when={p.proposal}>
                      <button
                        type="button"
                        class="font-medium text-blue-600 hover:underline"
                        onClick={() => open(p)}
                        disabled={busy()}
                      >
                        Review
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="text-gray-400 hover:text-red-500 hover:underline"
                      onClick={() => dismiss(p.name)}
                      disabled={busy()}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </For>
          </Show>

          <Show when={review()}>
            {(r) => (
              <div>
                <div class="mb-2 font-medium text-gray-900 dark:text-white">
                  {r().proposal.title}
                </div>
                <p class="mb-2 text-gray-600 dark:text-gray-300">
                  {allOf(r().groups).size} changes in {r().groups.length}{' '}
                  groups. Open a group to see its items, or untick it to leave
                  it out. You can undo after applying.
                </p>
                <Show when={r().plan.folders.length}>
                  <p class="mb-2 text-xs text-gray-500">
                    New folders (created only if a ticked change uses them):{' '}
                    {r()
                      .plan.folders.map((f) =>
                        f.parent ? `${f.parent}/${f.name}` : f.name,
                      )
                      .join(', ')}
                  </p>
                </Show>
                <div class="mb-2 flex gap-3 text-xs">
                  <button
                    type="button"
                    class="text-blue-600 hover:underline"
                    onClick={() => setSelected(allOf(r().groups))}
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    class="text-blue-600 hover:underline"
                    onClick={() => setSelected(new Set<number>())}
                  >
                    Select none
                  </button>
                </div>
                <div class="max-h-[32rem] overflow-y-auto rounded border border-gray-200 dark:border-gray-700">
                  <For each={r().groups}>
                    {(g) => (
                      <div class="border-b border-gray-100 last:border-0 dark:border-gray-800">
                        <div class="flex items-center gap-3 p-2">
                          <input
                            type="checkbox"
                            aria-label={g.label}
                            checked={countSelected(g) === g.items.length}
                            ref={(el) =>
                              createEffect(() => {
                                const n = countSelected(g)
                                el.indeterminate = n > 0 && n < g.items.length
                              })
                            }
                            onChange={() => toggleGroup(g)}
                          />
                          <button
                            type="button"
                            class="flex min-w-0 flex-1 items-center gap-2 text-left"
                            aria-expanded={expanded().has(g.key)}
                            onClick={() => toggleExpanded(g.key)}
                          >
                            <span class="truncate font-medium text-gray-900 dark:text-white">
                              {g.label}
                            </span>
                            <Show when={g.refiled}>
                              <span class="shrink-0 text-xs text-amber-600">
                                {g.refiled} from other folders
                              </span>
                            </Show>
                            <span class="ml-auto shrink-0 text-gray-500">
                              {countSelected(g) < g.items.length
                                ? `${countSelected(g)} / ${g.items.length}`
                                : g.items.length}
                            </span>
                            <span class="w-4 shrink-0 text-center text-gray-400">
                              {expanded().has(g.key) ? '▾' : '▸'}
                            </span>
                          </button>
                        </div>
                        <Show when={expanded().has(g.key)}>
                          <div class="pb-2 pl-6">
                            <For each={g.items}>{renderItem}</For>
                          </div>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
                <Show when={r().skipped.length}>
                  <details class="mt-2 text-xs text-gray-500">
                    <summary class="cursor-pointer">
                      {r().skipped.length} with nothing to apply
                    </summary>
                    <For each={r().skipped}>{renderItem}</For>
                  </details>
                </Show>
                <div class="mt-3 flex items-center gap-3">
                  <button
                    type="button"
                    class="rounded-lg bg-blue-700 px-5 py-2.5 font-medium text-white hover:bg-blue-800 disabled:opacity-60 dark:bg-blue-600"
                    onClick={apply}
                    disabled={busy() || selected().size === 0}
                  >
                    {busy() ? 'Applying…' : `Apply ${selected().size} selected`}
                  </button>
                  <button
                    type="button"
                    class="text-gray-500 hover:underline"
                    onClick={() => setReview(null)}
                    disabled={busy()}
                  >
                    Back
                  </button>
                  <span class="text-xs text-gray-400">
                    Unticked changes are discarded with the proposal.
                  </span>
                </div>
              </div>
            )}
          </Show>

          <Show when={message()}>
            <p class="mt-3 text-green-600">{message()}</p>
          </Show>
          <Show when={lastApplied() && !review()}>
            <button
              type="button"
              class="mt-2 font-medium text-blue-600 hover:underline disabled:opacity-60"
              onClick={undo}
              disabled={busy()}
            >
              Undo last apply
            </button>
          </Show>
          <Show when={error()}>
            <p class="mt-3 text-red-500">{error()}</p>
          </Show>
        </div>
      </div>
    </Show>
  )
}
