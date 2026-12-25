import { describe, expect, it } from 'vitest'

import { getPanelScope, getScopeFromPath } from './folder-scope'

describe('folder scope by page', () => {
  it.each([
    ['/', 'bookmark', 'bookmark'],
    ['/bookmarks', 'bookmark', 'bookmark'],
    ['/users', 'user', 'user'],
    ['/collections', null, 'bookmark'],
    ['/export', null, null],
    ['/type/likes', null, null],
  ])('%s: filters %s, panel shows %s', (path, scope, panel) => {
    expect(getScopeFromPath(path)).toBe(scope)
    expect(getPanelScope(path)).toBe(panel)
  })
})
