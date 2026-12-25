import { describe, it, expect } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { duplicateBooks, findBooks, parseBookName, scanBooks } from './books'

const SOURCE = '(z-library.sk, 1lib.sk, z-lib.sk)'
const library = (...files: string[]) =>
  files.map((f) => ({ ...parseBookName(f), path: f }))
const find = (files: string[], query: string) =>
  findBooks(library(...files), [query])[0].matches.map((m) => [m.path, m.match])

describe('parseBookName', () => {
  it.each([
    [`Quiet Rivers (Ada Moss) ${SOURCE}.epub`, 'Quiet Rivers', 'Ada Moss'],
    [
      `Old Songs (Poet, Bo Li (translation)) (Z-Library).pdf`,
      'Old Songs',
      'Poet, Bo Li (translation)',
    ],
    [
      `Kites (and Why They Fly) (Ada Moss) (Z-Library).epub`,
      'Kites (and Why They Fly)',
      'Ada Moss',
    ],
    [
      "A Gardener's Map -- Ada E_ Moss -- 1946 -- Some Press -- 978 -- ab12.epub",
      "A Gardener's Map",
      'Ada E. Moss',
    ],
    ['Basics of Kite Design-9781234567897.epub', 'Basics of Kite Design', null],
    ['Learning.Kites.2nd.Edition.pdf', 'Learning Kites 2nd Edition', null],
    ['Build a Kite (From Scratch).pdf', 'Build a Kite (From Scratch)', null],
    ['Kite Code (1).pdf', 'Kite Code', null],
    ['Kites _ a handbook.pdf', 'Kites: a handbook', null],
    [
      'Kites_in_the_Wind by Ada Moss.pdf',
      'Kites in the Wind by Ada Moss',
      null,
    ],
    ['978-3-031-00000-5.pdf', '978-3-031-00000-5', null],
    ['book.epub', 'book', null],
    [
      '风筝入门：基于竹子的实现 (李风) (Z-Library).pdf',
      '风筝入门：基于竹子的实现',
      '李风',
    ],
  ])('%s', (file, title, author) => {
    expect(parseBookName(file)).toMatchObject({ title, author })
  })
})

describe('findBooks', () => {
  it('matches across subtitles, case and punctuation', () => {
    const file = `The Art of Flying Kites Learning to Soar (Ada Moss) ${SOURCE}.epub`
    for (const q of [
      'The Art of Flying Kites',
      'the art of flying kites: learning to soar',
      'The Art of Flying Kites — Learning to Soar (2nd ed.)',
    ]) {
      expect(find([file], q)).toEqual([[file, 'exact']])
    }
    expect(find(['The Worlds Best Kite.pdf'], 'The World’s Best Kite')).toEqual(
      [['The Worlds Best Kite.pdf', 'exact']],
    )
  })

  it('never calls a short shared prefix exact', () => {
    const files = ['Kite Engineering Interviews.pdf', 'Math.pdf']
    expect(find(files, 'Kite Engineering')).toEqual([[files[0], 'possible']])
    expect(find(files, 'Math for Kite Builders')).toEqual([])
  })

  it('accepts a short title followed by its author only', () => {
    const file = `Kites (Ada Moss) ${SOURCE}.epub`
    expect(find([file], 'Kites')).toEqual([[file, 'exact']])
    expect(find([file], 'Kites by Ada Moss')).toEqual([[file, 'exact']])
    expect(find([file], 'Kites by Someone Else')).toEqual([])
  })

  it('matches Chinese titles at punctuation, not mid-phrase', () => {
    const file = '风筝入门：基于竹子的实现 (李风) (Z-Library).pdf'
    expect(find([file], '《风筝入门》')).toEqual([[file, 'exact']])
    expect(find(['风筝入门者的一生.pdf'], '风筝入门')).toEqual([
      ['风筝入门者的一生.pdf', 'possible'],
    ])
    expect(find([file], '潜水入门')).toEqual([])
  })

  it('puts exact matches first and returns at most 5', () => {
    const files = [
      ...Array.from({ length: 6 }, (_, i) => `More on Kite Design ${i}.pdf`),
      'Kite Design.pdf',
    ]
    const res = find(files, 'Kite Design')
    expect(res).toHaveLength(5)
    expect(res[0]).toEqual(['Kite Design.pdf', 'exact'])
    expect(find(files, '')).toEqual([])
  })
})

describe('scanBooks', () => {
  it('lists ebooks recursively, notes missing folders, changes nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xmark-books-'))
    mkdirSync(join(dir, 'New'))
    for (const f of ['A.pdf', 'New/B.EPUB', 'x.zip', '.hidden.pdf']) {
      writeFileSync(join(dir, f), '')
    }
    symlinkSync(dir, join(dir, 'loop'))
    const before = readdirSync(dir, { recursive: true })

    const one = scanBooks([dir])
    expect(one.books.map((b) => b.path).sort()).toEqual(['A.pdf', 'New/B.EPUB'])
    expect(one.books.find((b) => b.title === 'B')!.format).toBe('epub')
    expect(one.notes).toEqual([])

    const two = scanBooks([join(dir, 'New'), join(dir, 'gone')])
    expect(two.books.map((b) => b.path)).toEqual(['New/B.EPUB'])
    expect(two.notes).toHaveLength(1)
    expect(two.notes[0]).toContain('gone')

    // A folder inside another isn't counted twice.
    expect(scanBooks([dir, join(dir, 'New')]).books).toHaveLength(2)
    expect(readdirSync(dir, { recursive: true })).toEqual(before)
    expect(scanBooks([]).notes[0]).toContain('xmark books add')
  })
})

describe('duplicateBooks', () => {
  it('groups same titles and tells formats from copies', () => {
    const dupes = duplicateBooks(
      library(
        'Kite Code.pdf',
        'Kite Code (1).pdf',
        'Quiet Rivers.pdf',
        `Quiet Rivers (Ada Moss) ${SOURCE}.epub`,
        'Only One.pdf',
      ),
    )
    expect(
      dupes.map((d) => [d.title, d.formats_differ, d.books.length]),
    ).toEqual([
      ['Kite Code', false, 2],
      ['Quiet Rivers', true, 2],
    ])
  })
})
