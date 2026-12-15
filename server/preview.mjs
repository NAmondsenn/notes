/**
 * The numbers a visitor who is not signed in sees on the front page: totals, this week and the last eight weeks of the admin's
 * notes, as counts and dates of weeks only. Nothing that names or contains a note, folder or key fact leaves this file: every
 * value in the reply is built here from a number, and the page text is only ever counted, never copied.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'

const WEEKS = 8
const ASSET_NAME = /^[a-f0-9]{40}$/

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The text of an inline node that sits in a key fact, as the page reads it (a hard break is a new line, a formula is its source). */
function inlineText(node) {
  if (typeof node.text === 'string') return node.text
  if (node.type === 'hardBreak') return '\n'
  return typeof node.attrs?.tex === 'string' ? node.attrs.tex : ''
}

/**
 * How many key facts an editor document holds: a run of marked text inside one text block is one fact (adjacent marked
 * nodes join, an unmarked one or a new block ends it), a run of nothing but spaces is a slip and not counted, and a picture
 * with the `keyFact` attribute is one. A note kept as an HTML string counts none.
 */
export function keyFactsIn(content) {
  if (!isObject(content)) return 0
  let facts = 0
  const walk = (node) => {
    if (!isObject(node)) return
    if (node.type === 'image') {
      if (node.attrs?.keyFact) facts += 1
      return
    }
    if (!Array.isArray(node.content)) return
    // Marked children next to each other are one run; `real` says the run holds more than spaces.
    let inRun = false
    let real = false
    const close = () => {
      if (inRun && real) facts += 1
      inRun = false
      real = false
    }
    for (const child of node.content) {
      const marked = isObject(child) && Array.isArray(child.marks) && child.marks.some((mark) => mark?.type === 'keyFact')
      if (!marked) {
        close()
        walk(child)
        continue
      }
      inRun = true
      if (inlineText(child).trim()) real = true
    }
    close()
  }
  walk(content)
  return facts
}

/** Monday 00:00 (server local time) of the week `ms` falls in. */
export function weekStart(ms) {
  const day = new Date(ms)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  return day.getTime()
}

const dateOf = (ms) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const wordsIn = (text) => {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  return trimmed ? trimmed.split(/\s+/).length : 0
}

/** How many pictures are in the folder (their `.type` files and half-written temporaries are not pictures). */
async function countPictures(assets) {
  let count = 0
  try {
    for (const name of await fsp.readdir(assets)) if (ASSET_NAME.test(name)) count += 1
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  return count
}

/**
 * The numbers for one store (or all zeros for none). Notes in the Trash are left out of everything. A note is written when
 * it was created this week and edited when its last edit was; the store keeps only the last edit, so each note is in one week
 * of the chart.
 *
 * @param {{ index: Map, readData: Function, dir: string } | null} store
 * @returns {Promise<{ totals: object, thisWeek: object, weeks: { start: string, edited: number }[] }>}
 */
export async function previewNumbers(store, now = Date.now()) {
  // Week starts from this Monday back, found by date so a clock change never moves one by an hour.
  const starts = []
  const monday = new Date(weekStart(now))
  for (let back = WEEKS - 1; back >= 0; back--) {
    const d = new Date(monday)
    d.setDate(d.getDate() - 7 * back)
    starts.push(d.getTime())
  }
  const edited = new Array(WEEKS).fill(0)
  const thisWeekStart = starts[WEEKS - 1]
  let notes = 0
  let folders = 0
  let words = 0
  let keyFacts = 0
  let written = 0

  if (store) {
    for (const entry of store.index.values()) {
      if (entry.deleted) continue
      if (entry.kind === 'notebook') {
        folders += 1
        continue
      }
      if (entry.kind !== 'note') continue
      const data = await store.readData(entry.kind, entry.id)
      const meta = data?.meta
      if (!isObject(meta) || meta.trashedAt != null) continue
      notes += 1
      words += wordsIn(meta.text)
      keyFacts += keyFactsIn(data.content)
      if (Number(meta.createdAt) >= thisWeekStart) written += 1
      const last = Number.isFinite(Number(meta.updatedAt)) ? Number(meta.updatedAt) : entry.updatedAt
      // The last start at or before the edit; an edit before the first week is not in the chart.
      for (let i = WEEKS - 1; i >= 0; i--) {
        if (last >= starts[i]) {
          edited[i] += 1
          break
        }
      }
    }
  }
  const pictures = store ? await countPictures(path.join(store.dir, 'assets')) : 0
  return {
    totals: { notes, folders, words, pictures, keyFacts },
    thisWeek: { written, edited: edited[WEEKS - 1] },
    weeks: starts.map((start, i) => ({ start: dateOf(start), edited: edited[i] })),
  }
}
