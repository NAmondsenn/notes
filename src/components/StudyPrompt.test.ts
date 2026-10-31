import { describe, expect, test } from 'vitest'
import { topFolderOf } from '../lib/folders'
import type { TidalState } from '../lib/tidal'
import type { Notebook } from '../lib/types'
import { isTemplates, promptView } from './StudyPrompt'

const nb = (id: string, name: string, parentId?: string): Notebook => {
  const b: Notebook = { id, name, color: '#000000', createdAt: 1, updatedAt: 1 }
  if (parentId) b.parentId = parentId
  return b
}

const BOOKS = [
  nb('maths', 'Maths'),
  nb('algebra', 'Algebra', 'maths'),
  nb('templates', 'Templates'),
  nb('inner', 'Inner', 'templates'),
  // A subfolder named Templates inside a subject is an ordinary folder.
  nb('fake', 'Templates', 'maths'),
  nb('lost', 'Lost', 'gone'),
  nb('loop-a', 'Loop A', 'loop-b'),
  nb('loop-b', 'Loop B', 'loop-a'),
]

const DATA: TidalState = {
  timer: { active: false, paused: false, idle: false, elapsedMs: 0, source: null, detail: null, subject: null },
  goalSecs: 3600,
  prompt: { enabled: true, afterMins: 2, snoozedUntil: 0 },
  subjects: [{ id: 's1', name: 'Maths', color: '#000', itemId: 'maths' }],
  sessions: [],
  url: null,
}

const subjectOf = (id: string) => topFolderOf(BOOKS, id)

describe('the subject of a note in a folder', () => {
  test('a subfolder note offers its top-level folder', () => {
    const view = promptView(DATA, true, subjectOf('algebra'), false, 1000, 0)
    expect(view?.kind).toBe('start')
    expect(view?.subject?.name).toBe('Maths')
  })

  test('a note in an orphan folder or a loop has no subject, so the card offers the list', () => {
    for (const id of ['lost', 'loop-a', 'gone']) {
      expect(subjectOf(id)).toBeUndefined()
      const view = promptView(DATA, true, subjectOf(id), false, 1000, 0)
      expect(view?.kind).toBe('pick')
      expect(view?.subject).toBeNull()
    }
  })

  test('Templates is judged by the top-level folder, never by a subfolder name', () => {
    expect(isTemplates(subjectOf('templates'))).toBe(true)
    expect(isTemplates(subjectOf('inner'))).toBe(true)
    expect(isTemplates(subjectOf('fake'))).toBe(false)
    expect(isTemplates(BOOKS.find((b) => b.id === 'fake'))).toBe(false)
    expect(isTemplates(subjectOf('lost'))).toBe(false)
  })
})
