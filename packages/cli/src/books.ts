/**
 * The user's local ebook folders (spec: .kiro/specs/book-library/spec.md):
 * parse titles from file names and answer "do I already have this book?".
 * Only lists directories. Never opens a file: libraries often live in cloud
 * folders where reading one triggers a download.
 */
import { readdirSync } from 'node:fs'
import { basename, join, relative } from 'node:path'

import { expandHome, readConfig } from './data'

const BOOK_FILE = /\.(pdf|epub|mobi|azw3)$/i
export const MAX_MATCHES = 5

export interface Book {
  title: string
  author: string | null
  format: string
  /** Relative to its library folder; starts with that folder's name when
   * several are configured. */
  path: string
}

export interface BookMatch extends Book {
  match: 'exact' | 'possible'
}

export interface Library {
  books: Book[]
  /** Folders that were skipped, and why. */
  notes: string[]
}

/** Splits a trailing "(…)" group, honoring nested parentheses. */
function trailingParens(text: string): [rest: string, inner: string] | null {
  if (!text.endsWith(')')) return null
  let depth = 0
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === ')') depth++
    if (text[i] === '(' && --depth === 0) {
      const rest = text.slice(0, i).trim()
      return rest ? [rest, text.slice(i + 1, -1).trim()] : null
    }
  }
  return null
}

/** File names replace ":" and "." with "_" ("Clean code _ a…", "E_ Frankl"). */
function unescapeUnderscores(text: string): string {
  return text
    .replace(/\s+_\s+/g, ': ')
    .replace(/\b(\p{Lu})_(?=[\s;,]|$)/gu, '$1.')
    .replace(/_\s+/g, ': ')
    .replace(/_+/g, ' ')
    .trim()
}

export function parseBookName(file: string): Omit<Book, 'path'> {
  const name = file.normalize('NFC')
  const format = (name.match(BOOK_FILE)?.[1] || '').toLowerCase()
  const stem = name.replace(BOOK_FILE, '').trim()
  const unknown = { title: stem, author: null, format }

  // "Title -- Author -- 1946 -- Publisher -- ISBN -- hash -- source"
  const parts = stem.split(/\s+--\s+/)
  if (parts.length >= 3) {
    return {
      title: unescapeUnderscores(parts[0]),
      author: unescapeUnderscores(parts[1]) || null,
      format,
    }
  }

  let title = stem.replace(/\s*\(\d{1,2}\)$/, '') // "name (1)" copies
  let author: string | null = null
  // "Title (Author) (source site)". Without the source, trailing parentheses
  // are usually part of the title or a year.
  const source = trailingParens(title)
  if (source && /z-lib/i.test(source[1])) {
    title = source[0]
    const by = trailingParens(title)
    if (by) [title, author] = by
  }
  title = title
    .replace(/[\s_-]*z-lib\.org[\s_]*$/i, '')
    .replace(/-97[89]\d{10}$/, '')
  if (!/\s/.test(title)) {
    // "Grokking.Algorithms.2nd.Edition", "The_Little_Schemer"
    title = title.replace(/[._]+/g, ' ')
  }
  title = unescapeUnderscores(title)
  // Nothing but digits and punctuation (an ISBN) isn't a title.
  return /\p{L}/u.test(title) ? { title, author, format } : unknown
}

export function scanBooks(
  folders: string[] = readConfig().books || [],
): Library {
  const notes: string[] = []
  const found = new Map<string, Book>()
  const walk = (dir: string, root: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      notes.push(`skipped ${dir}: ${(err as Error).message}`)
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path, root)
      else if (entry.isFile() && BOOK_FILE.test(entry.name)) {
        if (found.has(path)) continue
        const rel = relative(root, path)
        found.set(path, {
          ...parseBookName(entry.name),
          path: folders.length > 1 ? join(basename(root), rel) : rel,
        })
      }
    }
  }
  for (const folder of folders) {
    const root = expandHome(folder)
    walk(root, root)
  }
  if (!folders.length) {
    notes.push('No book folders. Add one with: xmark books add <folder>')
  }
  return { books: [...found.values()], notes }
}

interface Token {
  text: string
  cjk: boolean
  /** Directly follows another CJK character: not a word boundary. */
  glued: boolean
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const TOKEN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+/gu

/** Words, with each CJK character on its own. */
function tokenize(text: string): Token[] {
  const clean = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/&/g, ' and ')
  const out: Token[] = []
  let end = -1
  for (const m of clean.matchAll(TOKEN)) {
    const cjk = CJK.test(m[0])
    const prev = out[out.length - 1]
    out.push({ text: m[0], cjk, glued: cjk && !!prev?.cjk && end === m.index })
    end = m.index! + m[0].length
  }
  return out
}

function isPrefix(short: Token[], long: Token[]): boolean {
  return (
    short.length > 0 &&
    short.length <= long.length &&
    short.every((t, i) => t.text === long[i].text) &&
    !long[short.length]?.glued
  )
}

/** Long enough that sharing it as a prefix means the same book. */
function isDistinctive(tokens: Token[]): boolean {
  const cjk = tokens.filter((t) => t.cjk).length
  return cjk >= 4 || tokens.length - cjk >= 3
}

function isExact(query: Token[], title: Token[], author: Token[]): boolean {
  if (isPrefix(query, title)) {
    return query.length === title.length || isDistinctive(query)
  }
  if (!isPrefix(title, query)) return false
  if (isDistinctive(title)) return true
  // A short title only counts when the rest of the query is its author.
  const names = new Set(author.map((t) => t.text))
  const rest = query.slice(title.length).filter((t) => t.text !== 'by')
  return rest.length > 0 && rest.every((t) => names.has(t.text))
}

const STOP_WORDS = new Set(
  'a an and by for from how in is it of on or the to with'.split(' '),
)

/** Terms for fuzzy overlap: words minus stop words, and CJK bigrams. */
function terms(tokens: Token[]): Set<string> {
  const out = new Set<string>()
  tokens.forEach((t, i) => {
    if (!t.cjk) {
      if (!STOP_WORDS.has(t.text)) out.add(t.text)
    } else if (t.glued) out.add(tokens[i - 1].text + t.text)
    else if (!tokens[i + 1]?.glued) out.add(t.text)
  })
  return out
}

/** For each query (a title, optionally with its author), books that match. */
export function findBooks(
  books: Book[],
  queries: string[],
): { query: string; matches: BookMatch[] }[] {
  const indexed = books.map((book) => {
    const title = tokenize(book.title)
    const author = tokenize(book.author || '')
    return { book, title, author, terms: terms([...title, ...author]) }
  })
  return queries.map((query) => {
    const tokens = tokenize(query)
    const wanted = [...terms(tokens)]
    const scored = indexed.flatMap((b) => {
      const exact = isExact(tokens, b.title, b.author)
      const shared = wanted.filter((t) => b.terms.has(t)).length
      const score = wanted.length ? shared / wanted.length : 0
      if (!exact && score < 0.7) return []
      // Of equally good matches, prefer the title closest in length.
      const extra = Math.abs(b.title.length - tokens.length)
      return [{ book: b.book, exact, score, extra }]
    })
    scored.sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        b.score - a.score ||
        a.extra - b.extra ||
        a.book.path.localeCompare(b.book.path),
    )
    return {
      query,
      matches: scored.slice(0, MAX_MATCHES).map(({ book, exact }) => ({
        ...book,
        match: exact ? ('exact' as const) : ('possible' as const),
      })),
    }
  })
}

export interface DuplicateGroup {
  title: string
  /** Every file has its own format (e.g. one PDF, one EPUB). */
  formats_differ: boolean
  books: Book[]
}

/** Files whose titles are the same. */
export function duplicateBooks(books: Book[]): DuplicateGroup[] {
  const groups = new Map<string, Book[]>()
  for (const book of books) {
    const key = tokenize(book.title)
      .map((t) => t.text)
      .join(' ')
    if (key) groups.set(key, [...(groups.get(key) || []), book])
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({
      title: group[0].title,
      formats_differ: new Set(group.map((b) => b.format)).size === group.length,
      books: group,
    }))
    .sort((a, b) => a.title.localeCompare(b.title))
}
