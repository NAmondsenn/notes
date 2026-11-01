import { Extension, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { overlayOf } from '../ink/extension'
import { layerOf, type Overlay } from '../ink/model'
import {
  buildChain,
  keepHeight,
  rowGaps,
  sheetGrid,
  sheetLimit,
  sheetsFor,
  tallRuns,
  type ChainItem,
  type Row,
  type TallBlock,
  type WrappedPicture,
} from './pagination'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    pagination: {
      setPagesView: (on: boolean) => ReturnType
    }
  }
}

export interface PaginationStorage {
  pages: number
  /** The sheet being looked at, from 1. */
  current: number
  /** Called when `pages` or `current` changes. */
  onChange: (() => void) | null
  /** Called when the view has turned itself off rather than let the layout run away. */
  onGiveUp: (() => void) | null
}

export function paginationStorage(editor: Editor): PaginationStorage {
  return editor.storage.pagination as PaginationStorage
}

/** Measure-and-apply rounds in one frame. Each block too tall for a sheet can need one. */
const MAX_PASSES = 4
/** Frames in a row that may end unsettled before the layout counts as one that never will. */
const MAX_UNSETTLED = 12

/**
 * Everything laid out as a unit, which a float pushes down rather than wraps around.
 * Code blocks aren't here: the view makes them ordinary blocks, so their lines step around gaps.
 */
const UNITS = "img:not(.wrap-float), table, h1, h2, h3, .pages-whole, .math-block, li[data-type='taskItem']"

/** The kinds of block that are a unit whether or not they have ink on them. */
const UNIT_NODES = new Set(['image', 'table', 'horizontalRule', 'mathBlock'])

interface GapState {
  on: boolean
  gaps: DecorationSet
}

const gapsKey = new PluginKey<GapState>('pageGaps')

const isOn = (state: EditorState) => gapsKey.getState(state)?.on ?? false

/** The distance from the top of `ancestor`, in layout px: a scaled page reads the same as a full-size one. */
export function layoutTop(el: HTMLElement, ancestor: HTMLElement): number {
  let top = 0
  for (let at: HTMLElement | null = el; at && at !== ancestor; at = at.offsetParent as HTMLElement | null) {
    top += at.offsetTop
  }
  return top
}

const isWrapped = (object: Overlay) => object.t === 'i' && layerOf(object) === 'wrap'

/** The ids of blocks with handwriting or a free picture anchored to them. */
function inkedBlocks(overlay: Overlay[]): Set<string> {
  return new Set(overlay.filter((object) => !isWrapped(object)).map((object) => object.a))
}

const marks = new WeakMap<PMNode, DecorationSet>()

/**
 * Ink is placed from the top of its block, so a block with ink must not split. A wrapped
 * picture is different: the browser lays it out with the text, wherever the text goes.
 */
function markedBlocks(state: EditorState): DecorationSet {
  const known = marks.get(state.doc)
  if (known) return known
  const overlay = overlayOf(state)
  const inked = inkedBlocks(overlay)
  const hosts = new Set(overlay.filter(isWrapped).map((object) => object.a))
  const found: Decoration[] = []
  if (overlay.length) {
    state.doc.descendants((node, pos) => {
      const bid = node.attrs.bid as string | null | undefined
      if (!bid) return true
      const names = [inked.has(bid) && 'pages-whole', hosts.has(bid) && 'pages-wrap-host'].filter(Boolean)
      if (names.length) found.push(Decoration.node(pos, pos + node.nodeSize, { class: names.join(' ') }))
      return true
    })
  }
  const set = DecorationSet.create(state.doc, found)
  marks.set(state.doc, set)
  return set
}

/** The rows of a table, leaving out the gaps put between them. */
function tableRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.rows).filter((row) => !row.classList.contains('pages-row-gap'))
}

function gapRowsHeight(table: HTMLTableElement): number {
  let height = 0
  for (const row of Array.from(table.rows)) if (row.classList.contains('pages-row-gap')) height += row.offsetHeight
  return height
}

const isHeading = (el: Element) => /^H[1-3]$/.test(el.tagName)

/** A heading's box reaches below its text to stay with what follows. This is the text alone. */
function headingHeight(el: HTMLElement): number {
  return el.offsetHeight - (parseFloat(getComputedStyle(el).paddingBottom) || 0)
}

/** A table splits between rows, unless ink is anchored to it. */
const splitsByRows = (el: HTMLElement): el is HTMLTableElement =>
  el instanceof HTMLTableElement && !el.classList.contains('pages-whole')

function boxes(parent: HTMLElement, items: ChainItem[], tag: string) {
  const box = (name: string, height: number) => {
    const el = document.createElement(tag)
    el.className = name
    el.style.height = `${height}px`
    return el
  }
  parent.replaceChildren(...items.flatMap((item) => [box('page-spacer', item.spacer), box('page-gap', item.gap)]))
}

function rowGapWidget(columns: number, height: number) {
  return () => {
    const row = document.createElement('tr')
    row.className = 'pages-row-gap'
    row.contentEditable = 'false'
    const cell = document.createElement('td')
    cell.colSpan = columns
    cell.style.height = `${height}px`
    row.append(cell)
    return row
  }
}

/** The floats that have to come after a wrapped picture in the source, inside its paragraph. */
function runWidget(items: ChainItem[]) {
  return () => {
    const run = document.createElement('span')
    run.className = 'page-run'
    run.contentEditable = 'false'
    boxes(run, items, 'span')
    return run
  }
}

/** What a set of gaps comes to, so two can be compared. Positions are the mapped, current ones. */
const describe = (found: Decoration[]) => found.map((d) => `${d.from}:${(d.spec as { id: string }).id}`).sort().join()

/**
 * Keeps the floats in step with the note. Lines step around the floats by themselves,
 * so this only has to count sheets and deal with blocks that can't step around anything.
 * All of its layout reads are layout px, so it works the same on a scaled page.
 */
class PageFlow {
  private readonly grid = sheetGrid()
  private page: HTMLElement | null = null
  private wrap: HTMLElement | null = null
  private chain: HTMLElement | null = null
  private canvas: Element | null = null
  private observer: ResizeObserver | null = null
  private frame = 0
  private scrollFrame = 0
  /** The sheet count last accepted. Growing past it is what the limit guards. */
  private sheets = 0
  private unsettled = 0
  private placed = ''

  constructor(
    private readonly view: EditorView,
    private readonly storage: PaginationStorage,
  ) {}

  update(previous: EditorState) {
    const { state } = this.view
    if (isOn(state) !== isOn(previous)) {
      if (isOn(state)) this.start()
      else this.stop()
    } else if (this.page && (state.doc !== previous.doc || !state.selection.eq(previous.selection))) {
      this.schedule()
    }
  }

  private start() {
    const { dom } = this.view
    this.page = dom.closest<HTMLElement>('.page')
    this.wrap = dom.closest<HTMLElement>('.doc-wrap')
    this.chain = this.wrap?.querySelector<HTMLElement>(':scope > .page-gaps') ?? null
    // Without a page to lay out, as in a headless editor, there is nothing to do.
    if (!this.page || !this.wrap || !this.chain) {
      this.page = null
      return
    }
    this.canvas = this.page.closest('.canvas')
    this.canvas?.addEventListener('scroll', this.onScroll, { passive: true })
    dom.addEventListener('compositionend', this.schedule)
    this.observer = new ResizeObserver(this.schedule)
    this.observer.observe(dom)
    this.observer.observe(this.wrap)
    // The title and tags above the column move everything when they change height.
    for (let el = this.wrap.previousElementSibling; el; el = el.previousElementSibling) this.observer.observe(el)
    this.run()
    // Editors share the storage, so the count may match the last note's and not count as a change.
    this.storage.onChange?.()
  }

  private stop() {
    this.teardown()
    this.chain?.replaceChildren()
    this.page = null
    this.sheets = 0
    this.unsettled = 0
    this.placed = ''
    this.publish(1, 1)
  }

  private teardown() {
    cancelAnimationFrame(this.frame)
    cancelAnimationFrame(this.scrollFrame)
    this.frame = 0
    this.scrollFrame = 0
    this.observer?.disconnect()
    this.observer = null
    this.canvas?.removeEventListener('scroll', this.onScroll)
    this.view.dom.removeEventListener('compositionend', this.schedule)
  }

  destroy() {
    this.teardown()
    this.page = null
  }

  private readonly schedule = () => {
    if (this.frame || !this.page) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (this.page) this.run()
    })
  }

  private readonly onScroll = () => {
    if (this.scrollFrame) return
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = 0
      if (this.page) this.publish(this.sheets, this.visibleSheet() + 1)
    })
  }

  /** Measure and apply until nothing changes, within limits that a broken layout can't get past. */
  private run() {
    // Touching the DOM around a composition can end it, and lose what is being typed.
    if (this.view.composing || !this.view.dom.isConnected) return
    let settled = false
    for (let pass = 0; pass < MAX_PASSES && !settled; pass++) {
      const plan = this.measure()
      if (!plan) return this.giveUp()
      settled = !this.apply(plan)
    }
    this.unsettled = settled ? 0 : this.unsettled + 1
    if (this.unsettled > MAX_UNSETTLED) return this.giveUp()
    if (!settled) this.schedule()
    this.publish(this.sheets, this.visibleSheet() + 1)
  }

  private giveUp() {
    const { view } = this
    view.dispatch(view.state.tr.setMeta(gapsKey, { on: false, gaps: DecorationSet.empty }).setMeta('addToHistory', false))
    this.storage.onGiveUp?.()
  }

  private measure() {
    const { grid, wrap, page } = this
    const columnTop = layoutTop(wrap!, page!)
    const sheets = sheetsFor(columnTop + wrap!.offsetHeight, grid)
    // The one check every way of running away has to pass: the limit doesn't depend on where
    // anything landed, so a block pushed down the note can't raise it.
    if (sheets > this.sheets && sheets > this.limit(columnTop)) return null
    return {
      sheets,
      chain: buildChain({
        grid,
        columnTop,
        sheets,
        omit: tallRuns(this.tallBlocks(), grid),
        pictures: this.wrappedPictures(),
      }),
    }
  }

  private limit(columnTop: number): number {
    const blocks = Array.from(this.view.dom.children) as HTMLElement[]
    return sheetLimit({
      columnTop,
      blockHeight: blocks.reduce((total, block) => total + this.heightOf(block), 0),
      blocks: blocks.length,
      inkReach: overlayOf(this.view.state).reduce((most, object) => Math.max(most, object.y + object.h), 0),
      grid: this.grid,
    })
  }

  private tooTall(el: HTMLElement): boolean {
    return el.offsetHeight > this.grid.contentHeight && this.heightOf(el) > this.grid.contentHeight
  }

  /** The height of a block as it would be with no gaps or reach added. */
  private heightOf(el: HTMLElement): number {
    if (el instanceof HTMLTableElement) return el.offsetHeight - gapRowsHeight(el)
    return isHeading(el) ? headingHeight(el) : el.offsetHeight
  }

  private tallBlocks(): TallBlock[] {
    const blocks: TallBlock[] = []
    let last: HTMLElement | null = null
    for (const el of Array.from(this.view.dom.querySelectorAll<HTMLElement>(UNITS))) {
      if (last?.contains(el) || !this.tooTall(el)) continue
      last = el
      const firstRow = splitsByRows(el) ? tableRows(el)[0]?.offsetHeight : undefined
      blocks.push({ top: this.flowTop(el), height: this.heightOf(el), firstRow })
    }
    return blocks
  }

  /** Where a block starts when nothing pushes it: under what comes before it. */
  private flowTop(el: HTMLElement): number {
    const before = el.previousElementSibling as HTMLElement | null
    if (!before) return layoutTop(el.parentElement!, this.page!)
    return layoutTop(before, this.page!) + this.heightOf(before)
  }

  private wrappedPictures(): WrappedPicture[] {
    const { doc } = this.view.state
    const overlay = overlayOf(this.view.state)
    const pictures = overlay.filter((object) => isWrapped(object) && !object.pin)
    if (!pictures.length) return []
    const inked = inkedBlocks(overlay)
    const at = new Map<string, number>()
    doc.descendants((node, pos) => {
      if (node.attrs.bid) at.set(node.attrs.bid as string, pos)
      return true
    })
    const found: WrappedPicture[] = []
    for (const picture of pictures) {
      const pos = at.get(picture.a)
      if (pos == null || inked.has(picture.a) || this.inTaskItem(doc, pos)) continue
      const host = this.view.nodeDOM(pos)
      if (!(host instanceof HTMLElement)) continue
      const top = layoutTop(host, this.page!)
      found.push({ pos, top, bottom: top + Math.max(0, picture.y) + picture.h })
    }
    return found.sort((a, b) => a.pos - b.pos)
  }

  /** A task item has a formatting context of its own, so a float in it can't reach the chain. */
  private inTaskItem(doc: PMNode, pos: number): boolean {
    const $pos = doc.resolve(pos)
    for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === 'taskItem') return true
    return false
  }

  /** Row gaps for tables too tall for a sheet. Smaller tables simply move to the next sheet whole. */
  private rowDecorations(): Decoration[] {
    const { view, page, grid } = this
    const found: Decoration[] = []
    for (const table of Array.from(view.dom.querySelectorAll('table'))) {
      if (!splitsByRows(table) || !this.tooTall(table)) continue
      const pos = view.posAtDOM(table, 0) - 1
      const node = view.state.doc.nodeAt(pos)
      if (node?.type.name !== 'table') continue
      let above = 0
      const rows: Row[] = tableRows(table).map((row) => {
        const before = row.previousElementSibling as HTMLElement | null
        if (before?.classList.contains('pages-row-gap')) above += before.offsetHeight
        const top = layoutTop(row, page!) - above
        return { top, bottom: top + row.offsetHeight }
      })
      let columns = 0
      node.child(0).forEach((cell) => (columns += cell.attrs.colspan as number))
      for (const gap of rowGaps(rows, grid)) {
        let rowPos = pos + 1
        for (let index = 0; index < gap.index; index++) rowPos += node.child(index).nodeSize
        const id = `row-${gap.height}`
        found.push(Decoration.widget(rowPos, rowGapWidget(columns, gap.height), { side: -1, ignoreSelection: true, key: id, id }))
      }
    }
    return found
  }

  /** A heading stays with the picture or table after it: its box reaches over the first of it. */
  private keepDecorations(): Decoration[] {
    const { view } = this
    const { doc } = view.state
    const inked = inkedBlocks(overlayOf(view.state))
    const found: Decoration[] = []
    doc.forEach((node, pos, index) => {
      if (node.type.name !== 'heading' || index + 1 >= doc.childCount) return
      const next = doc.child(index + 1)
      if (!UNIT_NODES.has(next.type.name) && !inked.has(next.attrs.bid as string)) return
      const heading = view.nodeDOM(pos)
      const after = view.nodeDOM(pos + node.nodeSize)
      if (!(heading instanceof HTMLElement) || !(after instanceof HTMLElement)) return
      // A table too tall for a sheet starts on the same sheet if its first row fits.
      const firstRow = splitsByRows(after) && this.tooTall(after) ? tableRows(after)[0]?.offsetHeight : undefined
      const reach = keepHeight(headingHeight(heading), firstRow ?? after.offsetHeight, this.grid)
      if (reach == null) return
      const id = `keep-${reach}`
      found.push(Decoration.node(pos, pos + node.nodeSize, { style: `padding-bottom:${reach}px;margin-bottom:-${reach}px` }, { id }))
    })
    return found
  }

  private runDecorations(chain: ChainItem[]): Decoration[] {
    const runs = new Map<number, ChainItem[]>()
    for (const item of chain) {
      if (item.after != null) runs.set(item.after, [...(runs.get(item.after) ?? []), item])
    }
    return Array.from(runs, ([pos, items]) => {
      const id = `run-${items.map((item) => `${item.sheet}:${item.spacer.toFixed(1)}`).join('/')}`
      // After the picture's own widget, which has side -1.
      return Decoration.widget(pos + 1, runWidget(items), { side: -0.5, marks: [], ignoreSelection: true, key: id, id })
    })
  }

  /** Put a plan in place. Says whether anything changed. */
  private apply({ sheets, chain }: { sheets: number; chain: ChainItem[] }): boolean {
    this.sheets = sheets
    const { view } = this
    const first = chain.filter((item) => item.after == null)
    const placed = JSON.stringify(first)
    const moved = placed !== this.placed
    if (moved) {
      this.placed = placed
      boxes(this.chain!, first, 'div')
    }
    const wanted = [...this.rowDecorations(), ...this.keepDecorations(), ...this.runDecorations(chain)]
    const current = gapsKey.getState(view.state)!.gaps
    if (describe(wanted) === describe(current.find())) return moved
    const gaps = DecorationSet.create(view.state.doc, wanted)
    view.dispatch(view.state.tr.setMeta(gapsKey, { gaps }).setMeta('addToHistory', false))
    return true
  }

  /**
   * The readout follows the caret while it is on screen, otherwise whatever is being read.
   * This is the only reading of the screen, because that is the question, and nothing
   * is laid out from the answer.
   */
  private visibleSheet(): number {
    const box = this.page!.getBoundingClientRect()
    const scale = box.width / this.page!.offsetWidth || 1
    const seen = this.canvas?.getBoundingClientRect()
    const caret = this.view.coordsAtPos(this.view.state.selection.head).top
    const onScreen = !seen || (caret >= seen.top && caret <= seen.bottom)
    const y = onScreen ? caret : (seen.top + seen.bottom) / 2
    return Math.min(this.grid.sheetAt((y - box.top) / scale), this.sheets - 1)
  }

  private publish(pages: number, current: number) {
    const { storage } = this
    if (storage.pages === pages && storage.current === current) return
    storage.pages = pages
    storage.current = current
    storage.onChange?.()
  }
}

/** Pages view: A4 sheets on screen, without a change to the note. */
export const Pagination = Extension.create<Record<string, never>, PaginationStorage>({
  name: 'pagination',

  addStorage() {
    return { pages: 1, current: 1, onChange: null, onGiveUp: null }
  },

  addCommands() {
    return {
      setPagesView:
        (on) =>
        ({ tr, dispatch }) => {
          dispatch?.(tr.setMeta(gapsKey, { on, gaps: DecorationSet.empty }).setMeta('addToHistory', false))
          return true
        },
    }
  },

  addProseMirrorPlugins() {
    const storage = this.storage
    return [
      new Plugin<GapState>({
        key: gapsKey,
        state: {
          init: () => ({ on: false, gaps: DecorationSet.empty }),
          apply(tr, value) {
            const change = tr.getMeta(gapsKey) as Partial<GapState> | undefined
            if (change) return { ...value, ...change }
            return tr.docChanged ? { ...value, gaps: value.gaps.map(tr.mapping, tr.doc) } : value
          },
        },
        props: {
          decorations: (state) => gapsKey.getState(state)?.gaps,
        },
        view(view) {
          const flow = new PageFlow(view, storage)
          return {
            update: (_view, previous) => flow.update(previous),
            destroy: () => flow.destroy(),
          }
        },
      }),
      new Plugin({
        key: new PluginKey('pageBlocks'),
        props: {
          decorations: (state) => (isOn(state) ? markedBlocks(state) : null),
        },
      }),
    ]
  },
})
