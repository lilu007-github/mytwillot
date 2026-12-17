# Feature Development Workflow

Decide by **what the change touches**, not by how big it is.

## Straight to code (no spec)

Bug fixes, UI tweaks, copy, refactors, internal changes nobody else depends on.

→ The spec is a test: write one that reproduces the problem or pins the behavior, then make it pass.

## One-page spec first

Anything that sets a **contract** — something another program, another part of the repo, or the user's stored data depends on:

- File formats shared by writer and reader (agent mirror, proposals, anything under the mirror folder)
- MCP tool names, parameters and annotations; CLI commands and config keys
- Trust boundaries (page world → content script → background; CLI never edits user data without review)
- Persisted storage (IndexedDB schema, `chrome.storage` keys)
- New pages or background processes that other features will build on

→ Steps:

1. Write `.kiro/specs/<feature>/spec.md`, one page:
   - **Problem** — what it solves, for whom
   - **Not doing** — explicit non-goals
   - **Contracts** — formats, names, parameters, config, with examples
   - **Key decisions** — each with its reason
   - **Files and tests** — where the change lands
   - **Open questions**
2. The user reviews it (a couple of minutes) before code is written.
3. Implement with tests. If a decision changes along the way, update the spec in the same change.

Commit the spec separately from the implementation.

## Existing specs

`multi-account-support`, `universal-folders`, `user-grid-view` and `agent-access` use the older `requirements.md` + `design.md` + `tasks.md` layout. Keep them; when extending one of those features, update its `design.md` (and add requirements if behavior changes) rather than converting it. New features use `spec.md`.

## Spec maintenance

- Specs describe what is true now; update them when the feature changes.
- Reference file paths so they stay navigable.
- Don't keep task checklists — the code and git history are the record.

## When unsure

If it's unclear whether a change sets a contract, ask:
> "This touches [X], which [Y] depends on. Want a one-page spec first, or straight to code?"

## Commits

Conventional commits: `feat:`, `fix:`, `refactor:`, `docs:`. See CLAUDE.md for gates and push rules.
