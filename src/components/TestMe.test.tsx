// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import type { TidalState } from '../lib/tidal'
import type { NoteMeta, Notebook } from '../lib/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// What Tidal last said, as the page's shared copy holds it.
const tidal = vi.hoisted(() => ({ data: null as TidalState | null, reachable: true }))
// Which notes the server has (this device's record of what it accepted or sent), and the sync state the page sees.
const device = vi.hoisted(() => ({ onServer: new Set<string>(), sync: 'synced', listeners: new Set<() => void>() }))
vi.mock('../lib/db', () => ({ store: { onServer: async (_kind: string, id: string) => device.onServer.has(id) } }))
vi.mock('../lib/sync', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    serverFetch: vi.fn(),
    useSyncState: () =>
      useSyncExternalStore(
        (fn) => {
          device.listeners.add(fn)
          return () => device.listeners.delete(fn)
        },
        () => device.sync,
      ),
  }
})
vi.mock('../lib/tidal', async (original) => ({
  ...(await original<typeof import('../lib/tidal')>()),
  useTidal: () => ({ data: tidal.data, reachable: tidal.reachable, syncedAt: 0, apply: () => {} }),
}))

const { TestMeHeading, TestMeMenuItem, useTestMe, sentHeading } = await import('./TestMe')
const { testMeHref } = await import('../lib/tidal')

const BLANK = 'https://blank.example.test'
const state = (extra: Partial<TidalState> = {}): TidalState => ({
  timer: { active: false, paused: false, idle: false, elapsedMs: 0, source: null, detail: null, subject: null },
  goalSecs: 3600,
  subjects: [],
  sessions: [],
  url: null,
  blankUrl: BLANK,
  ...extra,
})

const folder = (id: string, name: string, parentId?: string): Notebook => ({ id, name, color: '#000', createdAt: 1, updatedAt: 1, ...(parentId ? { parentId } : {}) })
const notebooks = [folder('maths', 'Maths'), folder('algebra', 'Algebra', 'maths'), folder('tpl', 'Templates'), folder('lost', 'Lost', 'gone')]
const note = (extra: Partial<NoteMeta> = {}): NoteMeta => ({
  id: 'note 1',
  notebookId: 'algebra',
  title: 'Quadratics',
  text: '',
  createdAt: 1,
  updatedAt: 1,
  trashedAt: null,
  ...extra,
})

/** As the note page uses it: the menu item for the whole note, and a button beside each heading. */
const drafts = new Set<string>()
function Probe({ meta, headings }: { meta: NoteMeta; headings: string[] }) {
  const testMe = useTestMe(meta, { notebooks, isDraft: (id) => drafts.has(id) })
  if (!testMe) return null
  return createElement(
    'div',
    null,
    createElement(TestMeMenuItem, { href: testMe(), onSelect: () => {} }),
    ...headings.map((h) => createElement(TestMeHeading, { key: h, href: testMe(h), heading: h })),
  )
}

let root: Root
let host: HTMLElement
beforeEach(() => {
  tidal.data = state()
  tidal.reachable = true
  device.onServer = new Set(['note 1'])
  device.sync = 'synced'
  drafts.clear()
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
})

async function show(meta: NoteMeta, headings: string[] = ['Roots & factors', 'Graphs']) {
  await act(async () => root.render(createElement(Probe, { meta, headings })))
  return [...host.querySelectorAll('a')]
}

describe('testMeHref', () => {
  test('opens Blank on the note, with the heading when one is named', () => {
    expect(testMeHref(state(), true, 'abc')).toBe(`${BLANK}/new?notes=abc`)
    expect(testMeHref(state(), true, 'abc', 'Roots & factors?')).toBe(`${BLANK}/new?notes=abc&heading=Roots%20%26%20factors%3F`)
    expect(testMeHref(state(), true, 'a b/c')).toBe(`${BLANK}/new?notes=a%20b%2Fc`)
    expect(testMeHref(state({ blankUrl: `${BLANK}/` }), true, 'abc')).toBe(`${BLANK}/new?notes=abc`)
  })

  test('is null when Tidal gave no address for Blank, is not answering, or the address is not a web one', () => {
    expect(testMeHref(state({ blankUrl: undefined }), true, 'abc')).toBeNull()
    expect(testMeHref(state({ blankUrl: null }), true, 'abc')).toBeNull()
    expect(testMeHref(state({ blankUrl: '' }), true, 'abc')).toBeNull()
    expect(testMeHref(state({ blankUrl: 'javascript:alert(1)//' }), true, 'abc')).toBeNull()
    expect(testMeHref(state(), false, 'abc')).toBeNull()
    expect(testMeHref(null, true, 'abc')).toBeNull()
  })
})

describe('Test me on this', () => {
  test('shows in the menu for the whole note and beside each heading, each opening a new tab', async () => {
    const links = await show(note())
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      `${BLANK}/new?notes=note%201`,
      `${BLANK}/new?notes=note%201&heading=Roots%20%26%20factors`,
      `${BLANK}/new?notes=note%201&heading=Graphs`,
    ])
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toContain('noopener')
    }
    expect(links[0].textContent).toBe('Test me on this')
    expect(links[1].getAttribute('aria-label')).toBe('Test me on this: Roots & factors')
  })

  test('is hidden until Tidal gives an address for Blank, and while Tidal is not answering', async () => {
    tidal.data = state({ blankUrl: undefined })
    expect(await show(note())).toHaveLength(0)
    tidal.data = null
    expect(await show(note())).toHaveLength(0)
    tidal.data = state()
    tidal.reachable = false
    expect(await show(note())).toHaveLength(0)
    tidal.reachable = true
    expect(await show(note())).toHaveLength(3)
  })

  test('is hidden for a note Tidal is not given: in the Trash, in Templates, or in a folder with no subject', async () => {
    expect(await show(note({ trashedAt: 5 }))).toHaveLength(0)
    expect(await show(note({ notebookId: 'tpl' }))).toHaveLength(0)
    expect(await show(note({ notebookId: 'lost' }))).toHaveLength(0)
    expect(await show(note({ notebookId: 'nowhere' }))).toHaveLength(0)
    expect(await show(note({ notebookId: 'maths' }))).toHaveLength(3)
  })
})

describe('notes the server does not have yet', () => {
  test('a new note shows no button until a sync has taken it to the server', async () => {
    device.onServer = new Set()
    expect(await show(note())).toHaveLength(0)
    // A sync runs and the server accepts the note.
    device.sync = 'syncing'
    await act(async () => device.listeners.forEach((fn) => fn()))
    device.onServer.add('note 1')
    device.sync = 'synced'
    await act(async () => device.listeners.forEach((fn) => fn()))
    expect([...host.querySelectorAll('a')]).toHaveLength(3)
  })

  test('a draft (a new note not yet written in) shows no button', async () => {
    drafts.add('note 1')
    expect(await show(note())).toHaveLength(0)
  })
})

describe('sentHeading', () => {
  const schema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      text: { group: 'inline' },
      paragraph: { group: 'block', content: 'inline*' },
      heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 } } },
      hardBreak: { group: 'inline', inline: true },
      mathInline: { group: 'inline', inline: true, atom: true, attrs: { tex: { default: '' } } },
      blockquote: { group: 'block', content: 'block+' },
      bulletList: { group: 'block', content: 'listItem+' },
      listItem: { content: 'block+' },
      table: { group: 'block', content: 'tableRow+' },
      tableRow: { content: 'tableCell+' },
      tableCell: { content: 'block+' },
    },
  })
  const t = (text: string) => schema.text(text)
  const h = (...content: ReturnType<typeof t>[]) => schema.node('heading', { level: 2 }, content)
  const doc = schema.node('doc', null, [
    h(t('  Plain   heading ')),
    h(t('Area is '), schema.node('mathInline', { tex: '\\pi r^2' })),
    h(t('Line'), schema.node('hardBreak'), t('break')),
    schema.node('blockquote', null, [h(t('Quoted'))]),
    schema.node('bulletList', null, [schema.node('listItem', null, [h(t('In a list'))])]),
    schema.node('table', null, [schema.node('tableRow', null, [schema.node('tableCell', null, [h(t('In a table'))])])]),
    h(t('x'.repeat(4100))),
  ])
  const sent: (string | null)[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') sent.push(sentHeading(doc, node, pos))
    return !node.isTextblock
  })

  test('names a heading as the copy Tidal is given does: equations as their formula, spaces closed up', () => {
    expect(sent.slice(0, 4)).toEqual(['Plain heading', 'Area is \\pi r^2', 'Line break', 'Quoted'])
    expect(sent[6]).toBe('x'.repeat(4000))
  })

  test('gives no name to a heading inside a list or a table, which that copy has as a line of its own', () => {
    expect(sent[4]).toBeNull()
    expect(sent[5]).toBeNull()
  })
})
