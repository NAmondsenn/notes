import { describe, expect, test } from 'vitest'
import { canMoveFolder, folderChoices, folderDeleteBody, folderPath, folderPathLabel, folderTree, subtreeIds, topFolderOf } from './folders'
import type { FolderNode } from './folders'
import { templatesNotebook } from './templates'
import type { NoteMeta, Notebook } from './types'

function nb(id: string, parentId: string | null | undefined, createdAt: number): Notebook {
  const book: Notebook = { id, name: id, color: '#000000', createdAt, updatedAt: createdAt }
  if (parentId !== undefined) book.parentId = parentId
  return book
}

const ids = (nodes: FolderNode[]) => nodes.map((n) => n.notebook.id)
const names = (books: Notebook[]) => books.map((b) => b.id)

// Maths > Algebra > Linear, Maths > Calculus; Art on its own.
const BOOKS = [
  nb('art', undefined, 5),
  nb('maths', null, 1),
  nb('linear', 'algebra', 3),
  nb('calculus', 'maths', 4),
  nb('algebra', 'maths', 2),
]

describe('folderTree', () => {
  test('nests folders and sorts siblings by createdAt', () => {
    const { roots, orphans } = folderTree(BOOKS)
    expect(ids(roots)).toEqual(['maths', 'art'])
    expect(orphans).toEqual([])
    const maths = roots[0]
    expect(ids(maths.children)).toEqual(['algebra', 'calculus'])
    expect(ids(maths.children[0].children)).toEqual(['linear'])
  })

  test('a flat library is all roots', () => {
    const { roots, orphans } = folderTree([nb('b', undefined, 2), nb('a', undefined, 1)])
    expect(ids(roots)).toEqual(['a', 'b'])
    expect(orphans).toEqual([])
  })

  test('a subfolder whose parent is missing is an orphan, and keeps its own children', () => {
    const { roots, orphans } = folderTree([nb('top', null, 1), nb('lost', 'gone', 2), nb('child', 'lost', 3)])
    expect(ids(roots)).toEqual(['top'])
    expect(ids(orphans)).toEqual(['lost'])
    expect(ids(orphans[0].children)).toEqual(['child'])
  })

  test('a cycle shows every folder once and does not hang', () => {
    const { roots, orphans } = folderTree([nb('top', null, 1), nb('a', 'b', 2), nb('b', 'a', 3), nb('c', 'b', 4)])
    expect(ids(roots)).toEqual(['top'])
    // The cycle is broken at its oldest member.
    expect(ids(orphans)).toEqual(['a'])
    const seen: string[] = []
    const walk = (n: FolderNode) => {
      seen.push(n.notebook.id)
      n.children.forEach(walk)
    }
    ;[...roots, ...orphans].forEach(walk)
    expect(seen.sort()).toEqual(['a', 'b', 'c', 'top'])
  })

  test('a folder that is its own parent is an orphan', () => {
    const { roots, orphans } = folderTree([nb('me', 'me', 1)])
    expect(roots).toEqual([])
    expect(ids(orphans)).toEqual(['me'])
    expect(orphans[0].children).toEqual([])
  })
})

describe('folderPath', () => {
  test('runs from the top folder down to the folder itself', () => {
    expect(names(folderPath(BOOKS, 'linear'))).toEqual(['maths', 'algebra', 'linear'])
    expect(names(folderPath(BOOKS, 'maths'))).toEqual(['maths'])
  })

  test('an unknown folder has no path', () => {
    expect(folderPath(BOOKS, 'nope')).toEqual([])
  })

  test('stops where the parent is missing', () => {
    const books = [nb('lost', 'gone', 1), nb('child', 'lost', 2)]
    expect(names(folderPath(books, 'child'))).toEqual(['lost', 'child'])
  })

  test('stops at a repeat in a cycle', () => {
    const books = [nb('a', 'b', 1), nb('b', 'a', 2)]
    expect(names(folderPath(books, 'a'))).toEqual(['b', 'a'])
    expect(names(folderPath([nb('me', 'me', 1)], 'me'))).toEqual(['me'])
  })
})

describe('subtreeIds', () => {
  test('is the folder and everything below it', () => {
    expect(subtreeIds(BOOKS, 'maths').sort()).toEqual(['algebra', 'calculus', 'linear', 'maths'])
    expect(subtreeIds(BOOKS, 'algebra').sort()).toEqual(['algebra', 'linear'])
    expect(subtreeIds(BOOKS, 'art')).toEqual(['art'])
  })

  test('an unknown folder has none', () => {
    expect(subtreeIds(BOOKS, 'nope')).toEqual([])
  })

  test('a cycle lists each folder once', () => {
    const books = [nb('a', 'b', 1), nb('b', 'a', 2), nb('c', 'b', 3)]
    expect(subtreeIds(books, 'a').sort()).toEqual(['a', 'b', 'c'])
    expect(subtreeIds([nb('me', 'me', 1)], 'me')).toEqual(['me'])
  })
})

describe('topFolderOf', () => {
  test('is the subject a folder belongs to', () => {
    expect(topFolderOf(BOOKS, 'linear')?.id).toBe('maths')
    expect(topFolderOf(BOOKS, 'maths')?.id).toBe('maths')
    expect(topFolderOf(BOOKS, 'art')?.id).toBe('art')
  })

  test('has none for an unknown folder, an orphan or a cycle', () => {
    expect(topFolderOf(BOOKS, 'nope')).toBeUndefined()
    expect(topFolderOf([nb('lost', 'gone', 1), nb('child', 'lost', 2)], 'child')).toBeUndefined()
    expect(topFolderOf([nb('a', 'b', 1), nb('b', 'a', 2)], 'a')).toBeUndefined()
  })
})

describe('canMoveFolder', () => {
  test('a subfolder may move under another folder, in the same subject or another', () => {
    expect(canMoveFolder(BOOKS, 'linear', 'calculus')).toBe(true)
    expect(canMoveFolder(BOOKS, 'linear', 'maths')).toBe(true)
    expect(canMoveFolder(BOOKS, 'linear', 'art')).toBe(true)
  })

  test('a top-level folder never moves', () => {
    expect(canMoveFolder(BOOKS, 'maths', 'art')).toBe(false)
    expect(canMoveFolder(BOOKS, 'art', 'maths')).toBe(false)
  })

  test('not into itself or its own subtree', () => {
    expect(canMoveFolder(BOOKS, 'algebra', 'algebra')).toBe(false)
    expect(canMoveFolder(BOOKS, 'algebra', 'linear')).toBe(false)
  })

  test('the parent must be a real folder', () => {
    expect(canMoveFolder(BOOKS, 'linear', 'nope')).toBe(false)
    expect(canMoveFolder(BOOKS, 'linear', null)).toBe(false)
    expect(canMoveFolder(BOOKS, 'linear', '')).toBe(false)
    expect(canMoveFolder(BOOKS, 'nope', 'maths')).toBe(false)
  })

  test('an orphan may be moved to a real folder, and a cycle cannot hang the check', () => {
    expect(canMoveFolder([nb('top', null, 1), nb('lost', 'gone', 2)], 'lost', 'top')).toBe(true)
    const loop = [nb('a', 'b', 1), nb('b', 'a', 2), nb('top', null, 3)]
    expect(canMoveFolder(loop, 'a', 'b')).toBe(false)
    expect(canMoveFolder(loop, 'a', 'top')).toBe(true)
  })
})

describe('Templates notebook', () => {
  test('only a top-level folder is the templates home', () => {
    const sub = { ...nb('t-sub', 'maths', 1), name: 'Templates' }
    const top = { ...nb('t-top', null, 2), name: 'templates' }
    expect(templatesNotebook([nb('maths', null, 0), sub])).toBeUndefined()
    expect(templatesNotebook([nb('maths', null, 0), sub, top])?.id).toBe('t-top')
  })
})

describe('folderDeleteBody', () => {
  const n = (id: string, notebookId: string, trashedAt: number | null = null): NoteMeta => ({
    id, notebookId, title: id, text: '', createdAt: 1, updatedAt: 1, trashedAt,
  })

  test('counts every live note in the subtree, not just the folder itself', () => {
    const notes = [n('a', 'algebra'), n('b', 'linear'), n('c', 'linear'), n('gone', 'linear', 5), n('other', 'art')]
    // maths has no notes of its own.
    expect(folderDeleteBody(BOOKS, notes, 'maths')).toBe(
      'Its 3 notes, including those in its subfolders, will move to the Trash, where you can restore them. Its 3 subfolders will be deleted too.',
    )
  })

  test('a folder with no notes and no subfolders is empty', () => {
    expect(folderDeleteBody(BOOKS, [n('x', 'art', 5)], 'art')).toBe('This folder is empty.')
  })

  test('says so when only subfolders would go', () => {
    expect(folderDeleteBody(BOOKS, [], 'algebra')).toBe('Its 1 subfolder will be deleted too.')
  })

  test('a folder without subfolders keeps the plain wording', () => {
    expect(folderDeleteBody(BOOKS, [n('a', 'linear')], 'linear')).toBe('Its 1 note will move to the Trash, where you can restore them.')
  })
})

describe('folderPathLabel', () => {
  test('joins the names from the top with " / "', () => {
    expect(folderPathLabel(BOOKS, 'linear')).toBe('maths / algebra / linear')
    expect(folderPathLabel(BOOKS, 'maths')).toBe('maths')
  })

  test('an unknown folder is Unfiled, and an orphan chain says so', () => {
    expect(folderPathLabel(BOOKS, 'gone')).toBe('Unfiled')
    const lost = [nb('lost', 'gone', 1), nb('below', 'lost', 2)]
    expect(folderPathLabel(lost, 'below')).toBe('Unfiled / lost / below')
  })

  test('stops at a loop instead of repeating', () => {
    const loop = [nb('a', 'b', 1), nb('b', 'a', 2)]
    expect(folderPathLabel(loop, 'a')).toBe('Unfiled / b / a')
  })
})

describe('folderChoices', () => {
  const summary = (list: ReturnType<typeof folderChoices>) => list.map((c) => `${' '.repeat(c.depth)}${c.id}${c.current ? '*' : ''}`)

  test('lists each folder under its parent, indented by depth', () => {
    expect(summary(folderChoices(BOOKS, () => true))).toEqual(['maths', ' algebra', '  linear', ' calculus', 'art'])
  })

  test('marks where the thing already is', () => {
    expect(summary(folderChoices(BOOKS, () => true, 'algebra'))).toContain(' algebra*')
  })

  test('leaves out a folder that cannot be picked, with everything below it', () => {
    const list = folderChoices(BOOKS, (id) => canMoveFolder(BOOKS, 'algebra', id), 'maths')
    expect(summary(list)).toEqual(['maths*', ' calculus', 'art'])
  })

  test('puts folders whose parent is gone last, under an Unfiled heading', () => {
    const books = [nb('maths', undefined, 1), nb('lost', 'gone', 2), nb('below', 'lost', 3)]
    const list = folderChoices(books, () => true)
    expect(summary(list)).toEqual(['maths', '__unfiled__', ' lost', '  below'])
    expect(list[1].heading).toBe(true)
  })
})
