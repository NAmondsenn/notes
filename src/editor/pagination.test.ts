// @vitest-environment jsdom
import { Editor, type JSONContent } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { extensions } from './extensions'
import {
  MAX_SHEETS,
  buildChain,
  keepHeight,
  placePictures,
  rowGaps,
  sheetGrid,
  sheetLimit,
  sheetsFor,
  tallRuns,
  withoutCuts,
} from './pagination'
import { layoutTop, withoutGaps } from './paginationLayout'
import { paginationStorage } from './paginationPlugin'

const grid = sheetGrid()

describe('sheetGrid', () => {
  test('is A4 at 96 dpi with Word margins, by default', () => {
    expect(grid.contentHeight).toBe(930.52)
    expect(grid.marginTop).toBe(96)
    expect(grid.period).toBe(1147)
    expect(grid.contentTop(1)).toBe(1243)
    expect(grid.contentBottom(0)).toBeCloseTo(1026.52)
  })

  test('takes other sizes, so print can use the same sums', () => {
    const paper = sheetGrid({ height: 1122.52, gap: 0 })
    expect(paper.period).toBe(1122.52)
    expect(paper.contentBottom(0)).toBeCloseTo(1026.52)
    expect(paper.contentHeight).toBe(930.52)
  })

  test('a point in the gap between sheets belongs to the next sheet', () => {
    expect(grid.sheetAt(0)).toBe(0)
    expect(grid.sheetAt(1122)).toBe(0)
    expect(grid.sheetAt(1124)).toBe(1)
    expect(grid.sheetAt(-500)).toBe(0)
  })
})

describe('sheetsFor', () => {
  test('empty document is one page', () => {
    expect(sheetsFor(0, grid)).toBe(1)
    expect(sheetsFor(208, grid)).toBe(1)
    expect(buildChain({ grid, columnTop: 208, sheets: sheetsFor(208, grid) })).toHaveLength(2)
  })

  test('counts the sheet the bottom lands on', () => {
    expect(sheetsFor(1026, grid)).toBe(1)
    expect(sheetsFor(1300, grid)).toBe(2)
    expect(sheetsFor(grid.period * 4 + 100, grid)).toBe(5)
  })
})

describe('buildChain', () => {
  test('puts a gap at the foot of every sheet, and one spare past the last', () => {
    const chain = buildChain({ grid, columnTop: 200, sheets: 2 })
    expect(chain.map((item) => item.sheet)).toEqual([0, 1, 2])
    expect(chain[0].spacer).toBeCloseTo(1026.52 - 200)
    expect(chain[1].spacer).toBeCloseTo(930.52)
    expect(chain[0].gap).toBeCloseTo(216.48, 1)
    expect(chain.every((item) => item.after === null)).toBe(true)
  })

  test('heights are whole 64ths of a pixel, so a long note stays on the grid', () => {
    const chain = buildChain({ grid, columnTop: 200, sheets: 500 })
    let y = 200
    for (const item of chain) {
      expect((item.spacer * 64) % 1).toBe(0)
      expect((item.gap * 64) % 1).toBe(0)
      y += item.spacer
      expect(Math.abs(y - grid.contentBottom(item.sheet))).toBeLessThan(0.02)
      y += item.gap
    }
  })

  test('on paper there are gaps only between sheets, so nothing adds a blank page', () => {
    expect(buildChain({ grid, columnTop: 200, sheets: 3, spare: false }).map((item) => item.sheet)).toEqual([0, 1])
    expect(buildChain({ grid, columnTop: 200, sheets: 1, spare: false })).toEqual([])
  })

  test('a chain never grows past a hard limit', () => {
    expect(buildChain({ grid, columnTop: 200, sheets: 1_000_000 }).length).toBeLessThanOrEqual(MAX_SHEETS)
    expect(buildChain({ grid, columnTop: 200, sheets: Number.POSITIVE_INFINITY }).length).toBeLessThanOrEqual(MAX_SHEETS)
    expect(buildChain({ grid, columnTop: 200, sheets: Number.NaN }).length).toBe(2)
  })

  test('starts a gap late if a block runs into it', () => {
    const chain = buildChain({ grid, columnTop: 200, sheets: 2, short: new Map([[0, grid.contentBottom(0) + 50]]) })
    expect(chain[0].spacer).toBeCloseTo(grid.contentBottom(0) + 50 - 200)
    expect(chain[0].gap).toBeCloseTo(grid.band - 50, 1)
    expect(chain[1].spacer).toBeCloseTo(grid.contentHeight, 1)
  })

  test('leaves out the gaps a tall block runs through, and keeps the rest on the grid', () => {
    const chain = buildChain({ grid, columnTop: 200, sheets: 3, omit: new Set([1]) })
    expect(chain.map((item) => item.sheet)).toEqual([0, 2, 3])
    expect(chain[1].spacer).toBeCloseTo(grid.contentBottom(2) - (grid.contentBottom(0) + grid.band))
  })

  test('the chain splits at wrapped pictures', () => {
    // A picture on the second sheet: gaps below it have to follow it in the source.
    const top = grid.contentTop(1) + 100
    const chain = buildChain({ grid, columnTop: 200, sheets: 3, pictures: [{ pos: 40, top, bottom: top + 300 }] })
    expect(chain.map((item) => [item.sheet, item.after])).toEqual([[0, null], [1, 40], [2, 40], [3, 40]])
    // The spacer starts from the picture's own paragraph, not from the gap before it.
    expect(chain[1].spacer).toBeCloseTo(grid.contentBottom(1) - top)
  })

  test('a picture on the first sheet moves the whole chain after it', () => {
    const chain = buildChain({ grid, columnTop: 200, sheets: 1, pictures: [{ pos: 7, top: 300, bottom: 500 }] })
    expect(chain.every((item) => item.after === 7)).toBe(true)
    expect(chain[0].spacer).toBeCloseTo(grid.contentBottom(0) - 300)
  })

  test('a picture crossing the foot of a sheet goes below that gap, and later gaps start from there', () => {
    const top = grid.contentBottom(0) - 50
    const chain = buildChain({ grid, columnTop: 200, sheets: 3, pictures: [{ pos: 9, top, bottom: top + 300 }] })
    expect(chain.map((item) => [item.sheet, item.after])).toEqual([[0, null], [1, 9], [2, 9], [3, 9]])
    expect(chain[1].spacer).toBeCloseTo(grid.contentHeight)
  })

  test('two pictures make three runs, in source order', () => {
    const one = grid.contentTop(1)
    const two = grid.contentTop(2)
    const chain = buildChain({
      grid,
      columnTop: 200,
      sheets: 3,
      pictures: [
        { pos: 5, top: one, bottom: one + 100 },
        { pos: 80, top: two, bottom: two + 100 },
      ],
    })
    expect(chain.map((item) => item.after)).toEqual([null, 5, 80, 80])
  })
})

describe('sheetLimit', () => {
  test('never asks for more than the hard limit', () => {
    expect(sheetLimit({ columnTop: 200, height: 1e12, inkReach: 0, grid })).toBe(MAX_SHEETS)
  })

  test('leaves room for the worst honest note', () => {
    // Blocks just over half a sheet each: every sheet holds one, so the note takes twice its height.
    const blocks = 40
    const height = blocks * (grid.contentHeight / 2 + 1)
    expect(sheetLimit({ columnTop: 200, height, inkReach: 0, grid })).toBeGreaterThanOrEqual(blocks)
  })

  test('counts handwriting that reaches below the text', () => {
    const plain = sheetLimit({ columnTop: 200, height: 500, inkReach: 0, grid })
    const inked = sheetLimit({ columnTop: 200, height: 500, inkReach: 5000, grid })
    expect(inked).toBeGreaterThan(plain)
  })
})

describe('tallRuns', () => {
  const omitted = (blocks: Parameters<typeof tallRuns>[0]) => [...tallRuns(blocks, grid).omit]
  const rows = (count: number, height = 40) => Array.from({ length: count }, (_, i) => ({ top: i * height, bottom: (i + 1) * height }))

  test('a block taller than a sheet leaves out the floats it crosses', () => {
    // Starts part-way down the first sheet, so it moves to the second and runs on to the third.
    expect(omitted([{ top: 400, height: 1500 }])).toEqual([1])
  })

  test('a very tall block crosses several gaps', () => {
    expect(omitted([{ top: grid.contentTop(0), height: 5000 }])).toEqual([0, 1, 2, 3])
  })

  test('a block already at the top of a sheet stays there', () => {
    expect(omitted([{ top: grid.contentTop(2), height: 1200 }])).toEqual([2])
  })

  test('a block ending in the space between sheets keeps the rest of that gap', () => {
    // Text after it has to go on to the next sheet, not land in the margin.
    const height = grid.contentHeight + 60
    const { omit, short } = tallRuns([{ top: grid.contentTop(0), height }], grid)
    expect([...omit]).toEqual([])
    expect(short.get(0)).toBeCloseTo(grid.contentTop(0) + height + 1)
  })

  test('tables are worked out top-down, each from where the one before really ends', () => {
    // All pushed past the end of the chain, one after another, as they are on opening: the first
    // pass has to bring every one of them back, not just the first.
    const table = rows(30)
    const far = 500_000
    const blocks = [0, 1, 2, 3].map((i) => ({ top: i ? far + i * 1240 : 400, bottom: far + i * 1240 + 1200, height: 1200, rows: table }))
    const { omit } = tallRuns(blocks, grid)
    expect(Math.max(...omit)).toBeLessThan(10)
  })

  test('absurd sizes end at a hard bound', () => {
    const started = Date.now()
    const { omit } = tallRuns([{ top: 0, height: 1e300 }], grid)
    expect(omit.size).toBeLessThanOrEqual(MAX_SHEETS)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('a picture between tables moves with the table above it', () => {
    // Pushed past the chain, as on opening: the picture's paragraph is read from far down the note too.
    const far = 500_000
    const table = rows(30)
    const blocks = [{ pos: 10, top: 400, bottom: far + 1200, height: 1200, rows: table }]
    const pictures = [{ pos: 20, hostTop: far + 1250, offset: 12, height: 214, width: 284, side: 'right' as const }]
    const { placed } = tallRuns(blocks, grid, pictures, 626)
    expect(placed[0].top).toBeLessThan(5000)
  })

  test('a table waits below a wrapped picture that hangs over from the paragraph before it', () => {
    const pictures = [{ pos: 5, hostTop: 300, offset: 12, height: 400, width: 284, side: 'right' as const }]
    const blocks = [{ pos: 20, top: 400, height: 1400, rows: rows(35) }]
    const { splits } = tallRuns(blocks, grid, pictures, 626)
    // Starts at 712, below the picture, so the first sheet holds fewer rows than it would from 400.
    expect(splits[0][0].index).toBe(Math.floor((grid.contentBottom(0) - 712) / 40))
  })

  test('a table already in place is left where it is', () => {
    const first = { top: 400, height: 1400, rows: rows(35) }
    const gaps = tallRuns([first], grid).splits[0]
    const bottom = 400 + 1400 + gaps.reduce((total, gap) => total + gap.height, 0)
    const second = { top: bottom + 40, bottom: bottom + 1440, height: 1400, rows: rows(35) }
    const alone = tallRuns([second], grid)
    expect(tallRuns([{ ...first, bottom }, second], grid).splits[1]).toEqual(alone.splits[0])
  })

  test('a tall table starts where it is when its first row fits', () => {
    const table = rows(50)
    expect(omitted([{ top: 400, height: 2000, rows: table }])).toEqual([0, 1])
  })

  test('a tall table moves to the next sheet when its first row does not fit', () => {
    const top = grid.contentBottom(0) - 10
    expect(omitted([{ top, height: 2200, rows: rows(55) }])).toEqual([1, 2])
  })

  test('space left at the foot of a sheet counts towards the end of a table', () => {
    // Rows of 500: each sheet holds one and leaves 430 empty, so the table is far longer than its height.
    const table = rows(6, 500)
    const { omit, splits } = tallRuns([{ top: grid.contentTop(0), height: 3000, rows: table }], grid)
    expect(splits[0]).toHaveLength(5)
    expect([...omit]).toEqual([0, 1, 2, 3, 4])
  })

  test('a table ending part-way down a sheet leaves the gap at its foot', () => {
    const { omit } = tallRuns([{ top: grid.contentTop(0), height: 1200, rows: rows(3, 400) }], grid)
    expect(omit.has(0)).toBe(true)
    expect(omit.has(1)).toBe(false)
  })
})

describe('placePictures', () => {
  const picture = (hostTop: number, offset: number, height = 300, pos = 5, side: 'left' | 'right' = 'right') => ({ pos, hostTop, offset, height, width: 280, side })
  const place = (...pictures: Parameters<typeof placePictures>[0]) => placePictures(pictures, 602, grid)

  test('a picture that fits stays where it was put', () => {
    const [placed] = place(picture(300, 40))
    expect(placed).toEqual({ pos: 5, top: 300, bottom: 640, margin: 40 })
  })

  test('a picture crossing the foot of a sheet moves to the top of the next', () => {
    const top = grid.contentBottom(0) - 100
    expect(place(picture(top, 12))[0]).toEqual({ pos: 5, top: grid.contentTop(1), bottom: grid.contentTop(1) + 300, margin: 0 })
  })

  test('a picture deep in a long paragraph stays with its text, not past the last sheet', () => {
    // Text below a gap has moved down by the gap, so the picture goes with it.
    const [placed] = place(picture(208, 1000, 200))
    const wanted = 208 + 1000 + grid.band
    expect(placed.top).toBe(grid.contentTop(1))
    expect(placed.margin).toBeCloseTo(wanted - grid.contentTop(1))
    expect(placed.bottom).toBeCloseTo(wanted + 200)
  })

  test('how deep it is makes no difference to its size', () => {
    expect(place(picture(208, 800, 200))[0].bottom - place(picture(208, 800, 200))[0].margin - place(picture(208, 800, 200))[0].top).toBe(200)
  })

  test('a picture as tall as a sheet still finishes', () => {
    const [placed] = place(picture(500, 300, grid.contentHeight + 200))
    expect(placed.top).toBe(grid.contentTop(1))
  })

  test('a picture with no room beside the one before goes below it', () => {
    const first = picture(300, 0, 300, 5)
    const second = { ...picture(350, 0, 200, 9), width: 400 }
    const [one, two] = place(first, second)
    expect(two.top).toBe(one.bottom)
  })

  test('a picture with room beside the one before stays level with it', () => {
    const [, two] = place(picture(300, 0, 300, 5), picture(350, 0, 200, 9))
    expect(two.top).toBe(350)
  })

  test('a third picture goes below the pair that fills the column', () => {
    const [, , three] = place(picture(300, 0, 300, 5, 'left'), picture(310, 0, 300, 7, 'right'), picture(320, 0, 100, 9, 'left'))
    expect(three.top).toBe(600)
  })

  test('on one side, a picture goes beside the last one or below it, never back past it', () => {
    // The first has ended, but the second still reaches to the middle, and there is no room past it.
    const left = (hostTop: number, height: number, pos: number) => ({ ...picture(hostTop, 0, height, pos, 'left'), width: 284 })
    const [, two, three] = placePictures([left(208, 300, 5), left(271, 300, 7), left(520, 100, 9)], 626, grid)
    expect(two.top).toBe(271)
    expect(three.top).toBe(two.bottom)
  })

  test('a picture wider than the column finishes, below whatever is there', () => {
    const wide = { ...picture(300, 0, 200, 9), width: 640 }
    const [alone] = placePictures([wide], 626, grid)
    expect(alone.top).toBe(300)
    const [first, second] = placePictures([picture(300, 0, 300, 5), wide], 626, grid)
    expect(second.top).toBe(first.bottom)
  })

  test('a picture with no width finishes too', () => {
    expect(placePictures([{ ...picture(300, 0, 200), width: 0 }], 626, grid)).toHaveLength(1)
  })

  test('absurd numbers from a damaged note end, at a hard bound', () => {
    const started = Date.now()
    const placed = placePictures([picture(300, 1e300, 200), { ...picture(1e300, 0, 200, 9), width: Number.POSITIVE_INFINITY }], 626, grid)
    expect(placed).toHaveLength(2)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('a float cannot sit higher than one before it in the note', () => {
    const [, two] = place(picture(600, 200, 100, 5), picture(300, 0, 100, 9))
    expect(two.top).toBeGreaterThanOrEqual(600)
  })

  test('pushed down by the one before, it still moves on if it no longer fits', () => {
    const first = picture(grid.contentBottom(0) - 400, 0, 300, 5)
    const second = { ...picture(grid.contentBottom(0) - 390, 0, 300, 9), width: 400 }
    const [, two] = place(first, second)
    expect(two.top).toBe(grid.contentTop(1))
  })
})

describe('rowGaps', () => {
  const row = (top: number, height: number) => ({ top, bottom: top + height })

  test('a row crossing the foot of a sheet moves down, and the rows after it follow', () => {
    const bottom = grid.contentBottom(0)
    const gaps = rowGaps([row(bottom - 90, 50), row(bottom - 40, 50), row(bottom + 10, 50)], grid)
    expect(gaps).toHaveLength(1)
    expect(gaps[0].index).toBe(1)
    expect(gaps[0].height).toBeCloseTo(grid.contentTop(1) - (bottom - 40))
  })

  test('a row taller than a sheet is left to run over', () => {
    expect(rowGaps([row(grid.contentTop(1), 2000)], grid)).toEqual([])
  })

  test('the row after one that ran over starts on a sheet, not in the margin', () => {
    // Runs over from the first sheet and ends in the space above the second sheet's text.
    const tall = row(grid.contentTop(0), grid.contentTop(1) - grid.contentTop(0) - 30)
    const gaps = rowGaps([tall, row(tall.bottom, 40)], grid)
    expect(gaps).toEqual([{ index: 1, height: 30 }])
  })

  test('the gaps stay on the grid across several sheets', () => {
    const rows = Array.from({ length: 80 }, (_, i) => row(grid.contentTop(0) + i * 40, 40))
    const gaps = rowGaps(rows, grid)
    expect(gaps.length).toBeGreaterThanOrEqual(2)
    let shift = 0
    for (const gap of gaps) {
      shift += gap.height
      const top = rows[gap.index].top + shift
      expect((top - grid.marginTop) % grid.period).toBeCloseTo(0)
    }
  })
})

describe('keepHeight', () => {
  test('reaches over the block after the heading', () => {
    expect(keepHeight(40, 300, grid)).toBeGreaterThanOrEqual(300)
  })

  test('gives up when heading and block could never share a sheet', () => {
    expect(keepHeight(60, grid.contentHeight - 10, grid)).toBeNull()
  })
})

/* ---------- The plugin, in a fake page: jsdom has no layout, so the tests supply one ---------- */

const NOTE: JSONContent = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Some words.' }] },
    { type: 'image', attrs: { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', width: '100%' } },
  ],
}

describe('Pagination', () => {
  let frames: FrameRequestCallback[]
  let observers: (() => void)[]
  let page: HTMLElement
  let chain: HTMLElement
  let editor: Editor
  /** Layout px for an element, by selector. */
  let sizes: Record<string, number>
  let wrapHeight: () => number

  const runFrames = (max = 200) => {
    for (let i = 0; i < max && frames.length; i++) frames.shift()!(0)
  }

  beforeEach(() => {
    frames = []
    observers = []
    sizes = {}
    wrapHeight = () => 400
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          observers.push(fn)
        }
        observe() {}
        disconnect() {}
      },
    )
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('doc-wrap') ? 208 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('doc-wrap')) return wrapHeight()
      for (const [selector, height] of Object.entries(sizes)) if (this.matches(selector)) return height
      return 30
    })
    page = document.createElement('article')
    page.className = 'page'
    page.innerHTML = '<div class="doc-wrap"><div class="page-gaps"></div><div class="doc-host"></div></div>'
    document.body.append(page)
    chain = page.querySelector('.page-gaps')!
    editor = new Editor({ element: page.querySelector('.doc-host')!, extensions, content: NOTE })
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 0, right: 0, top: 300, bottom: 320 })
  })

  afterEach(() => {
    editor.destroy()
    page.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('doc JSON is identical on, off and on again', () => {
    const before = JSON.stringify(editor.getJSON())
    editor.commands.setPagesView(true)
    runFrames()
    expect(JSON.stringify(editor.getJSON())).toBe(before)
    editor.commands.setPagesView(false)
    expect(JSON.stringify(editor.getJSON())).toBe(before)
    editor.commands.setPagesView(true)
    runFrames()
    expect(JSON.stringify(editor.getJSON())).toBe(before)
  })

  test('turning the view on and off fires no update, so nothing is saved', () => {
    const update = vi.fn()
    editor.on('update', update)
    editor.commands.setPagesView(true)
    runFrames()
    editor.commands.setPagesView(false)
    expect(update).not.toHaveBeenCalled()
  })

  test('off leaves no gaps behind', () => {
    editor.commands.setPagesView(true)
    expect(chain.children.length).toBeGreaterThan(0)
    editor.commands.setPagesView(false)
    expect(chain.children.length).toBe(0)
    expect(paginationStorage(editor).pages).toBe(1)
  })

  test('empty document is one page', () => {
    editor.commands.setContent('')
    wrapHeight = () => 0
    editor.commands.setPagesView(true)
    expect(paginationStorage(editor)).toMatchObject({ pages: 1, current: 1 })
  })

  test('counts sheets from the column, and says when the count changes', () => {
    const onChange = vi.fn()
    paginationStorage(editor).onChange = onChange
    wrapHeight = () => 3000
    editor.commands.setPagesView(true)
    expect(paginationStorage(editor).pages).toBe(3)
    expect(onChange).toHaveBeenCalled()
  })

  test('says the count on starting, even when it is the same as the last note had', () => {
    // Editors share this storage, and a new note's readout hasn't heard anything yet.
    const onChange = vi.fn()
    Object.assign(paginationStorage(editor), { pages: 1, current: 1, onChange })
    editor.commands.setPagesView(true)
    expect(paginationStorage(editor).pages).toBe(1)
    expect(onChange).toHaveBeenCalled()
  })

  test('layout px only', () => {
    // On a phone the page is scaled with a transform. Screen rectangles are then smaller than
    // the layout, so sums that read them put the gaps in the wrong place and can run away.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5, left: 0, right: 40, bottom: 9, width: 40, height: 4 } as DOMRect)
    wrapHeight = () => 3000
    editor.commands.setPagesView(true)
    expect(paginationStorage(editor).pages).toBe(3)
    expect(parseFloat((chain.firstElementChild as HTMLElement).style.height)).toBeCloseTo(grid.contentBottom(0) - 208)
  })

  test('layoutTop adds up offsets as far as the element asked for', () => {
    const outer = document.createElement('div')
    const inner = document.createElement('div')
    const fake = (el: HTMLElement, top: number, parent: HTMLElement | null) => {
      Object.defineProperty(el, 'offsetTop', { value: top })
      Object.defineProperty(el, 'offsetParent', { value: parent })
    }
    const leaf = document.createElement('div')
    fake(leaf, 7, inner)
    fake(inner, 100, outer)
    expect(layoutTop(leaf, outer)).toBe(107)
  })

  test('a layout that keeps growing turns the view off instead of freezing', () => {
    // A block nothing detects: every gap added pushes it, and the note with it, further down.
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    wrapHeight = () => 400 + chain.children.length * grid.period
    editor.commands.setPagesView(true)
    runFrames(500)
    expect(onGiveUp).toHaveBeenCalledTimes(1)
    expect(chain.children.length).toBe(0)
    expect(paginationStorage(editor).pages).toBe(1)
    expect(frames).toHaveLength(0)
  })

  test('a note too long for the hard limit also turns the view off', () => {
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    sizes['.doc'] = 1_000_000_000
    wrapHeight = () => grid.period * (MAX_SHEETS + 5)
    editor.commands.setPagesView(true)
    runFrames()
    expect(onGiveUp).toHaveBeenCalledTimes(1)
  })

  test('a block made taller by the gaps themselves cannot raise the limit', () => {
    // Squeezed beside a gap, a block grows with every gap added, and so does anything worked out
    // from block heights. With the gaps taken out for a moment it is back to its real height.
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    const wrap = page.querySelector('.doc-wrap') as HTMLElement
    const inflated = () => (wrap.hasAttribute('data-measuring') ? 300 : 300 + chain.children.length * 2000)
    wrapHeight = inflated
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('doc-wrap') || this.matches('.doc, .doc > *')) return inflated()
      return 30
    })
    editor.commands.setPagesView(true)
    runFrames(500)
    expect(onGiveUp).toHaveBeenCalledTimes(1)
    expect(wrap.hasAttribute('data-measuring')).toBe(false)
  })

  test('a layout that never settles stops at a few passes, then turns the view off', () => {
    // Flips between two answers without growing: the guard on growth alone would not see it.
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    let flip = false
    wrapHeight = () => ((flip = !flip) ? 1500 : 2800)
    editor.commands.setPagesView(true)
    runFrames(500)
    expect(onGiveUp).toHaveBeenCalledTimes(1)
    expect(frames).toHaveLength(0)
  })

  test('a layout that settles but moves again on every resize is stopped too', () => {
    // Each frame ends settled, so the frame count alone would never see it, and it would run for ever.
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    wrapHeight = () => 1500
    editor.commands.setPagesView(true)
    runFrames()
    for (let frame = 0; frame < 1000 && !onGiveUp.mock.calls.length; frame++) {
      wrapHeight = () => (frame % 2 ? 1500 : 2800)
      for (const observer of observers) observer()
      runFrames()
    }
    expect(onGiveUp).toHaveBeenCalledTimes(1)
  })

  test('a new edit starts the count again, so a run of edits is not taken for a layout that never settles', () => {
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    let flip = false
    wrapHeight = () => ((flip = !flip) ? 1500 : 2800)
    editor.commands.setPagesView(true)
    for (let key = 0; key < 40; key++) {
      runFrames(6)
      editor.commands.insertContent('x')
    }
    expect(onGiveUp).not.toHaveBeenCalled()
    // And left alone, it still gives up.
    runFrames(500)
    expect(onGiveUp).toHaveBeenCalledTimes(1)
  })

  test('an error while measuring turns the view off rather than breaking the note', () => {
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    editor.commands.setPagesView(true)
    runFrames()
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => {
      throw new Error('no layout')
    })
    editor.commands.insertContent('x')
    runFrames()
    vi.restoreAllMocks()
    expect(onGiveUp).toHaveBeenCalledTimes(1)
    expect(chain.children.length).toBe(0)
  })

  test('the marker is down only while a round of layout runs, on every round', () => {
    const seen: (string | null)[] = []
    wrapHeight = () => {
      seen.push(localStorage.getItem('folio.pages.trying'))
      return 400
    }
    editor.commands.setPagesView(true)
    expect(seen.length).toBeGreaterThan(0)
    expect(localStorage.getItem('folio.pages.trying')).toBeNull()
    seen.length = 0
    editor.commands.insertContent('x')
    runFrames()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((value) => value != null)).toBe(true)
    expect(localStorage.getItem('folio.pages.trying')).toBeNull()
  })

  test('a layout still settling across frames leaves no marker between them', () => {
    let flip = false
    wrapHeight = () => ((flip = !flip) ? 1500 : 2800)
    editor.commands.setPagesView(true)
    expect(frames.length).toBeGreaterThan(0)
    expect(localStorage.getItem('folio.pages.trying')).toBeNull()
  })

  test('the marker is taken up when a round of layout fails', () => {
    editor.commands.setPagesView(true)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => {
      throw new Error('no layout')
    })
    editor.commands.insertContent('x')
    runFrames()
    vi.restoreAllMocks()
    expect(localStorage.getItem('folio.pages.trying')).toBeNull()
  })

  test('the chain is held to the limit while a layout settles, so a pushed block in passing does no harm', () => {
    const onGiveUp = vi.fn()
    paginationStorage(editor).onGiveUp = onGiveUp
    let reads = 0
    // Far too tall on the first read only, the way a block is when it hasn't been placed yet.
    wrapHeight = () => (++reads === 1 ? grid.period * 400 : 300)
    editor.commands.setPagesView(true)
    runFrames()
    expect(onGiveUp).not.toHaveBeenCalled()
    expect(paginationStorage(editor).pages).toBe(1)
  })

  test('leaving a note mid-print puts print back', () => {
    editor.commands.setPagesView(true)
    window.dispatchEvent(new Event('beforeprint'))
    expect(document.getElementById('pages-print')).not.toBeNull()
    editor.destroy()
    expect(document.getElementById('pages-print')).toBeNull()
    expect(document.documentElement.classList.contains('pages-printing')).toBe(false)
    editor = new Editor({ element: page.querySelector('.doc-host')!, extensions, content: NOTE })
  })

  test('a print that never says it has finished is noticed from the media query', () => {
    let listener: ((event: { matches: boolean }) => void) | null = null
    vi.stubGlobal('matchMedia', () => ({ addEventListener: (_: string, fn: typeof listener) => (listener = fn), removeEventListener: () => {} }))
    editor.commands.setPagesView(true)
    window.dispatchEvent(new Event('beforeprint'))
    listener!({ matches: true })
    expect(document.getElementById('pages-print')).not.toBeNull()
    listener!({ matches: false })
    expect(document.getElementById('pages-print')).toBeNull()
  })

  test('a block too tall for a sheet leaves out its gaps, and a stable note stops measuring', () => {
    sizes['img'] = 1500
    wrapHeight = () => 3000
    editor.commands.setPagesView(true)
    runFrames()
    expect(frames).toHaveLength(0)
    const gaps = chain.querySelectorAll('.page-gap').length
    expect(gaps).toBeLessThan(paginationStorage(editor).pages + 1)
  })

  test('no re-measure during composition', () => {
    editor.commands.setPagesView(true)
    runFrames()
    wrapHeight = () => 3000
    const composing = vi.spyOn(editor.view, 'composing', 'get').mockReturnValue(true)
    editor.commands.insertContent('x')
    runFrames()
    expect(paginationStorage(editor).pages).toBe(1)
    composing.mockReturnValue(false)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    runFrames()
    expect(paginationStorage(editor).pages).toBe(3)
  })

  test('printing puts the chain on the paper grid, and puts it back', () => {
    const onChange = vi.fn()
    wrapHeight = () => 2000
    editor.commands.setPagesView(true)
    runFrames()
    const screen = chain.innerHTML
    paginationStorage(editor).onChange = onChange
    const layout = vi.fn()
    editor.view.dom.addEventListener('pages-layout', layout)

    window.dispatchEvent(new Event('beforeprint'))
    expect(document.documentElement.classList.contains('pages-printing')).toBe(true)
    expect(document.getElementById('pages-print')?.textContent).toContain('margin: 0')
    expect(parseFloat(page.style.getPropertyValue('--pages-head'))).toBe(208 - 96)
    expect(chain.querySelectorAll('.page-gap')).toHaveLength(1)
    expect(parseFloat((chain.querySelector('.page-gap') as HTMLElement).style.height)).toBeCloseTo(192, 1)
    expect(layout).toHaveBeenCalledTimes(1)
    // Nothing re-measures underneath the print, and the readout doesn't move.
    for (const observer of observers) observer()
    runFrames()
    expect(onChange).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('afterprint'))
    expect(document.documentElement.classList.contains('pages-printing')).toBe(false)
    expect(document.getElementById('pages-print')).toBeNull()
    expect(chain.innerHTML).toBe(screen)
    expect(layout).toHaveBeenCalledTimes(2)
  })

  test('printing with the view off leaves everything alone', () => {
    editor.commands.setPagesView(true)
    editor.commands.setPagesView(false)
    window.dispatchEvent(new Event('beforeprint'))
    expect(document.documentElement.classList.contains('pages-printing')).toBe(false)
    expect(document.getElementById('pages-print')).toBeNull()
  })

  test('a resize re-measures', () => {
    editor.commands.setPagesView(true)
    runFrames()
    wrapHeight = () => 3000
    for (const observer of observers) observer()
    runFrames()
    expect(paginationStorage(editor).pages).toBe(3)
  })

  test('never writes to the editor DOM', () => {
    editor.commands.setPagesView(true)
    runFrames()
    const dom = editor.view.dom as HTMLElement
    expect(dom.querySelector('.page-gap')).toBeNull()
    expect(chain.querySelector('.page-gap')).not.toBeNull()
  })

  test('blocks with ink are marked whole, and a wrapped picture does not count as ink', () => {
    editor.commands.setContent({
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { bid: 'ink' }, content: [{ type: 'text', text: 'one' }] },
        { type: 'paragraph', attrs: { bid: 'wrap' }, content: [{ type: 'text', text: 'two' }] },
      ],
    })
    const overlay = [
      { id: 's', t: 's', a: 'ink', x: 0, y: 0, w: 10, h: 10, c: 'auto', s: 2, p: '0,0' },
      { id: 'w', t: 'i', a: 'wrap', x: 0, y: 0, w: 10, h: 10, src: 'x', l: 'w' },
    ]
    editor.view.dispatch(editor.state.tr.setDocAttribute('overlay', overlay))
    editor.commands.setPagesView(true)
    const dom = editor.view.dom as HTMLElement
    expect(dom.querySelector('[data-bid="ink"]')!.classList.contains('pages-whole')).toBe(true)
    expect(dom.querySelector('[data-bid="wrap"]')!.classList.contains('pages-whole')).toBe(false)
    expect(dom.querySelector('[data-bid="wrap"]')!.classList.contains('pages-wrap-host')).toBe(true)
    editor.commands.setPagesView(false)
    expect(dom.querySelector('.pages-whole')).toBeNull()
  })
})

describe('taking the gaps back out', () => {
  test('a position loses every cut at or above it, and none below', () => {
    const cuts = [
      { at: 1000, by: 200 },
      { at: 2200, by: 150.5 },
    ]
    expect(withoutCuts(400, cuts)).toBe(400)
    expect(withoutCuts(999, cuts)).toBe(999)
    expect(withoutCuts(1000, cuts)).toBe(800)
    expect(withoutCuts(2199, cuts)).toBe(1999)
    expect(withoutCuts(2300, cuts)).toBe(1949.5)
  })

  test('a position a hair above a cut, from rounding, still counts as past it', () => {
    expect(withoutCuts(999.6, [{ at: 1000, by: 200 }])).toBeCloseTo(799.6)
  })

  test('a cut can be negative, for a capped picture pulling up what follows', () => {
    expect(withoutCuts(1500, [{ at: 1000, by: -300 }])).toBe(1800)
  })

  test('nothing cut, nothing moved', () => {
    expect(withoutCuts(1234.5, [])).toBe(1234.5)
  })

  test('taking the gaps out for a read leaves the scroll where it was', () => {
    const canvas = document.createElement('div')
    canvas.className = 'canvas'
    const wrap = document.createElement('div')
    canvas.append(wrap)
    canvas.scrollTop = 4653
    const read = withoutGaps(wrap, () => {
      expect(wrap.hasAttribute('data-measuring')).toBe(true)
      // What a browser does when the note gets shorter under the scroll.
      canvas.scrollTop = 3415
      return 'read'
    })
    expect(read).toBe('read')
    expect(canvas.scrollTop).toBe(4653)
    expect(wrap.hasAttribute('data-measuring')).toBe(false)
  })
})
