import { type EntityScope } from 'utils/types'

/** Scope whose items the page lists, so folder clicks filter it in place. */
export function getScopeFromPath(pathname: string): EntityScope | null {
  if (pathname === '/' || pathname === '/bookmarks') return 'bookmark'
  if (pathname === '/users') return 'user'
  return null
}

/**
 * Scope of the sidebar folder panel. Collections shows bookmark folders but
 * lists no items: it isn't a filterable page, so entering it still clears the
 * folder filter and folder clicks open the bookmarks page.
 */
export function getPanelScope(pathname: string): EntityScope | null {
  return pathname === '/collections' ? 'bookmark' : getScopeFromPath(pathname)
}
