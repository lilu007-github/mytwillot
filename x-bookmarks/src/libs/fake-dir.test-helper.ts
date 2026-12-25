/** Directory handle over a path → content map (only what proposals use). */
export function fakeDir(files: Map<string, string>) {
  const dir = (prefix: string): any => ({
    kind: 'directory',
    async getDirectoryHandle(child: string) {
      const p = `${prefix}${child}/`
      if (![...files.keys()].some((k) => k.startsWith(p))) {
        throw Object.assign(new Error('missing'), { name: 'NotFoundError' })
      }
      return dir(p)
    },
    async *entries() {
      const names = new Set<string>()
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        if (!rest.includes('/')) names.add(rest)
      }
      for (const name of names) {
        yield [
          name,
          {
            kind: 'file',
            async getFile() {
              return { text: async () => files.get(prefix + name)! }
            },
          },
        ]
      }
    },
    async removeEntry(name: string) {
      if (!files.delete(prefix + name)) {
        throw Object.assign(new Error('missing'), { name: 'NotFoundError' })
      }
    },
  })
  return dir('')
}
