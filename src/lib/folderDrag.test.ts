import { describe, expect, test } from 'vitest'
import { dropAllowed } from './folderDrag'
import type { Notebook } from './types'

const nb = (id: string, parentId: string | undefined, createdAt: number): Notebook => {
  const b: Notebook = { id, name: id, color: '#000000', createdAt, updatedAt: createdAt }
  if (parentId) b.parentId = parentId
  return b
}

// Maths > Algebra > Linear, Maths > Calculus; Art on its own.
const BOOKS = [nb('maths', undefined, 1), nb('algebra', 'maths', 2), nb('linear', 'algebra', 3), nb('calculus', 'maths', 4), nb('art', undefined, 5)]

describe('dropAllowed', () => {
  test('a note goes to any other folder', () => {
    const note = { kind: 'note', id: 'n1', from: 'maths' } as const
    expect(dropAllowed(BOOKS, note, 'algebra')).toBe(true)
    expect(dropAllowed(BOOKS, note, 'art')).toBe(true)
  })

  test('a note dropped on its own folder, or on a folder that is not there, does nothing', () => {
    const note = { kind: 'note', id: 'n1', from: 'maths' } as const
    expect(dropAllowed(BOOKS, note, 'maths')).toBe(false)
    expect(dropAllowed(BOOKS, note, 'gone')).toBe(false)
  })

  test('a subfolder goes under another folder, but not into itself, below itself or where it already is', () => {
    const folder = { kind: 'folder', id: 'algebra' } as const
    expect(dropAllowed(BOOKS, folder, 'art')).toBe(true)
    expect(dropAllowed(BOOKS, folder, 'calculus')).toBe(true)
    expect(dropAllowed(BOOKS, folder, 'algebra')).toBe(false)
    expect(dropAllowed(BOOKS, folder, 'linear')).toBe(false)
    expect(dropAllowed(BOOKS, folder, 'maths')).toBe(false)
  })

  test('a top-level folder never moves', () => {
    expect(dropAllowed(BOOKS, { kind: 'folder', id: 'art' }, 'maths')).toBe(false)
  })
})
