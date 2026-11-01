import { Extension, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { overlayOf } from '../ink/extension'
import { WRAP_GAP, layerOf, type Overlay } from '../ink/model'
import {
  buildChain,
  keepHeight,
  placeUnits,
  sheetGrid,
  sheetLimit,
  sheetsFor,
  type ChainItem,
  type RowGap,
  type WrappedPicture,
} from './pagination'
import { enterPrint, leavePrint, paperGrid } from './paginationPrint'
import { headingHeight, layoutTop, readTallBlocks, splitsByRows, tableRows, tooTall, withoutGaps } from './paginationLayout'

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
  /** Called the first time a layout settles after the view comes on. */
  onSettled: (() => void) | null
}

export function paginationStorage(editor: Editor): PaginationStorage {
  return editor.storage.pagination as PaginationStorage
}

/** Measure-and-apply rounds in one frame. Each block too tall for a sheet can need one. */
const MAX_PASSES = 4
/** Frames in a row that may end unsettled before the layout counts as one that never will. */
const MAX_UNSETTLED = 12
/** A pause this long, in ms, means whatever moved the layout has stopped. */
const RESTLESS_PAUSE = 1000
/** Changes in a row, with no edit and hardly a pause, before the layout counts as one that won't stay put. */
const MAX_RESTLESS = 120

/** The kinds of block that are a unit whether or not they have ink on them. */
const UNIT_NODES = new Set(['image', 'table', 'horizontalRule', 'mathBlock'])

/** What one round of measuring decided. */
interface Plan {
  sheets: number
  /** Whether the note wanted more sheets than it can honestly need. */
  over: boolean
  chain: ChainItem[]
  tables: { table: HTMLTableElement; gaps: RowGap[] }[]
  /** Where wrapped pictures go, and the elements to tell. */
  floats: { el: HTMLElement; margin: number }[]
}

interface GapState {
  on: boolean
  gaps: DecorationSet
}

const gapsKey = new PluginKey<GapState>('pageGaps')

const screenGrid = sheetGrid()

const isOn = (state: EditorState) => gapsKey.getState(state)?.on ?? false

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

/**
 * A wrapped picture's paragraph moves with every line added above it, and the spacer in its run
 * has to follow. Widgets are ours, so this is a plain write. Going through a transaction
 * for it would redraw the paragraph on every line, under the caret.
 */
function updateRun(run: HTMLElement, items: ChainItem[]) {
  const spacers = run.querySelectorAll<HTMLElement>('.page-spacer')
  items.forEach((item, index) => {
    const height = `${item.spacer}px`
    if (spacers[index] && spacers[index].style.height !== height) spacers[index].style.height = height
  })
}

/** What a set of gaps comes to, so two can be compared. Positions are the mapped, current ones. */
const describe = (found: Decoration[]) => found.map((d) => `${d.from}:${(d.spec as { id: string }).id}`).sort().join()

/**
 * Keeps the floats in step with the note. Lines step around the floats by themselves,
 * so this only has to count sheets and deal with blocks that can't step around anything.
 * All of its layout reads are layout px, so it works the same on a scaled page.
 */
class PageFlow {
  private grid = screenGrid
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
  private restless = 0
  private lastMove = 0
  private placed = ''
  private printing = false
  /** Where the reader was, to go back to after printing. */
  private scrollTop = 0
  private printMedia: MediaQueryList | null = null
  /** Until the first layout has settled. */
  private starting = false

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
      // A new edit is a new layout to settle, so the count of frames is for this one alone.
      if (state.doc !== previous.doc) {
        this.unsettled = 0
        this.restless = 0
      }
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
    // A breakpoint can change a margin above the column, which changes no size an observer sees.
    window.addEventListener('resize', this.schedule)
    window.addEventListener('beforeprint', this.beforePrint)
    window.addEventListener('afterprint', this.afterPrint)
    // In case a browser or a cancelled print never says it has finished.
    this.printMedia = window.matchMedia?.('print') ?? null
    this.printMedia?.addEventListener('change', this.onPrintMedia)
    this.observer = new ResizeObserver(this.schedule)
    this.observer.observe(dom)
    this.observer.observe(this.wrap)
    // The title and tags above the column move everything when they change height.
    for (let el = this.wrap.previousElementSibling; el; el = el.previousElementSibling) this.observer.observe(el)
    this.starting = true
    this.run()
    // Editors share the storage, so the count may match the last note's and not count as a change.
    this.storage.onChange?.()
  }

  private stop() {
    this.afterPrint()
    this.teardown()
    this.chain?.replaceChildren()
    this.view.dom.querySelectorAll<HTMLElement>('img.wrap-float').forEach((el) => el.style.removeProperty('--wrap-y'))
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
    window.removeEventListener('resize', this.schedule)
    window.removeEventListener('beforeprint', this.beforePrint)
    window.removeEventListener('afterprint', this.afterPrint)
    this.printMedia?.removeEventListener('change', this.onPrintMedia)
  }

  destroy() {
    this.releasePrint()
    this.teardown()
    this.page = null
  }

  /** Print is laid out once, straight after this, so everything has to be in place by the time it returns. */
  private readonly beforePrint = () => {
    const { page, wrap, grid } = this
    if (!page || !wrap || this.printing) return
    this.printing = true
    this.scrollTop = this.canvas?.scrollTop ?? 0
    enterPrint(page, layoutTop(wrap, page) - grid.marginTop)
    this.grid = paperGrid
    this.run()
    this.view.dom.dispatchEvent(new Event('pages-layout'))
  }

  private readonly afterPrint = () => {
    if (!this.releasePrint()) return
    this.run()
    this.view.dom.dispatchEvent(new Event('pages-layout'))
    const { canvas, scrollTop } = this
    if (!canvas) return
    canvas.scrollTop = scrollTop
    // Chromium can still be on the print layout at this point, which is too short to scroll that far.
    requestAnimationFrame(() => {
      canvas.scrollTop = scrollTop
    })
  }

  /** Print state is on the whole document, so it can't be left behind when this note goes. */
  private releasePrint(): boolean {
    if (!this.printing) return false
    if (this.page) leavePrint(this.page)
    this.printing = false
    this.grid = screenGrid
    return true
  }

  private readonly onPrintMedia = (event: { matches: boolean }) => {
    if (!event.matches) this.afterPrint()
  }

  private readonly schedule = () => {
    if (this.frame || !this.page || this.printing) return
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

  /**
   * Measure and apply until nothing changes, within limits that a broken layout can't get past.
   * Nothing in here is worth breaking a note for, so any error turns the view off.
   */
  private run() {
    // Touching the DOM around a composition can end it, and lose what is being typed.
    if (this.view.composing || !this.view.dom.isConnected) return
    try {
      this.settle()
    } catch (err) {
      console.error(err)
      this.giveUp()
    }
  }

  private settle() {
    let settled = false
    let over = false
    let pass = 0
    for (; pass < MAX_PASSES && !settled; pass++) {
      const plan = this.measure()
      over = plan.over
      settled = !this.apply(plan)
    }
    this.unsettled = settled ? 0 : this.unsettled + 1
    if ((settled && over) || this.unsettled > MAX_UNSETTLED || this.tooRestless(pass > 1)) return this.giveUp()
    if (this.printing) return
    if (!settled) this.schedule()
    else if (this.starting) {
      this.starting = false
      this.storage.onSettled?.()
    }
    this.publish(this.sheets, this.visibleSheet() + 1)
  }

  /**
   * Whether the layout keeps moving with nothing to move it. Each frame can end settled and
   * still start up again from the resize it caused, which would go on for as long as the note is open.
   */
  private tooRestless(moved: boolean): boolean {
    if (!moved) return false
    const now = performance.now()
    this.restless = now - this.lastMove > RESTLESS_PAUSE ? 1 : this.restless + 1
    this.lastMove = now
    return this.restless > MAX_RESTLESS
  }

  private giveUp() {
    const { view } = this
    view.dispatch(view.state.tr.setMeta(gapsKey, { on: false, gaps: DecorationSet.empty }).setMeta('addToHistory', false))
    this.storage.onGiveUp?.()
  }

  private measure(): Plan {
    const { grid, wrap, page, view } = this
    const columnTop = layoutTop(wrap!, page!)
    const tall = readTallBlocks(view.dom as HTMLElement, page!, grid.contentHeight, (el) => view.posAtDOM(el, 0))
    const wrapped = this.wrappedPictures()
    const { omit, short, splits, placed } = placeUnits(tall.map(({ block }) => block), grid, wrapped.map(({ picture }) => picture), wrap!.offsetWidth)
    // A float reaches past the end of the text without making anything taller.
    const lowest = Math.max(columnTop + wrap!.offsetHeight, ...placed.map((picture) => picture.bottom))
    const wanted = sheetsFor(lowest, grid)
    // The one check every way of running away has to pass. The limit comes from a height read with
    // the gaps taken out, so no block that grows because of the gaps can raise it. The chain never
    // goes past it, even for the moment a block is out of place before it settles.
    const sheets = wanted > this.sheets ? Math.min(wanted, this.limit(columnTop)) : wanted
    return {
      sheets,
      over: sheets < wanted,
      chain: buildChain({ grid, columnTop, sheets, spare: !this.printing, omit, short, pictures: placed }),
      tables: tall.flatMap(({ el }, index) => (splitsByRows(el) ? [{ table: el, gaps: splits[index] }] : [])),
      floats: wrapped.map(({ el }, index) => ({ el, margin: placed[index].margin })),
    }
  }

  private limit(columnTop: number): number {
    const overlay = overlayOf(this.view.state)
    const wrappedHeight = overlay.filter(isWrapped).reduce((total, object) => total + object.h + WRAP_GAP, 0)
    const reach = overlay.reduce((most, object) => Math.max(most, object.y + object.h), 0)
    return sheetLimit({
      columnTop,
      height: withoutGaps(this.wrap!, () => this.view.dom.offsetHeight),
      // Wrapped pictures can stack up end to end, however little text they sit beside.
      inkReach: reach + wrappedHeight,
      grid: this.grid,
    })
  }

  /** Wrapped pictures whose floats share the chain's formatting context, in source order. */
  private wrappedPictures(): { picture: WrappedPicture; el: HTMLElement }[] {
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
    const found: { picture: WrappedPicture; el: HTMLElement }[] = []
    for (const picture of pictures) {
      const pos = at.get(picture.a)
      if (pos == null || inked.has(picture.a) || this.inTaskItem(doc, pos)) continue
      const host = this.view.nodeDOM(pos)
      if (!(host instanceof HTMLElement)) continue
      const el = host.querySelector<HTMLElement>(`[data-wrap-id="${picture.id}"]`)
      if (!el) continue
      const style = getComputedStyle(el)
      found.push({
        el,
        picture: {
          pos,
          hostTop: layoutTop(host, this.page!),
          // A damaged note could hold anything, and this one number is all the sums below trust from it.
          offset: Number.isFinite(picture.y) ? Math.max(0, picture.y) : 0,
          // As it is on the page, which the view may have capped, rather than as it is in the note.
          height: el.offsetHeight + WRAP_GAP,
          width: el.offsetWidth + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0),
          side: style.float === 'right' ? 'right' : 'left',
        },
      })
    }
    return found.sort((a, b) => a.picture.pos - b.picture.pos)
  }

  /** A task item has a formatting context of its own, so a float in it can't reach the chain. */
  private inTaskItem(doc: PMNode, pos: number): boolean {
    const $pos = doc.resolve(pos)
    for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === 'taskItem') return true
    return false
  }

  /** The gaps between rows of tables too tall for a sheet. Smaller tables move to the next sheet whole. */
  private rowDecorations(tables: { table: HTMLTableElement; gaps: RowGap[] }[]): Decoration[] {
    const { view } = this
    return tables.flatMap(({ table, gaps }) => {
      const pos = view.posAtDOM(table, 0) - 1
      const node = view.state.doc.nodeAt(pos)
      if (node?.type.name !== 'table') return []
      let columns = 0
      node.child(0).forEach((cell) => (columns += cell.attrs.colspan as number))
      return gaps.map((gap) => {
        let rowPos = pos + 1
        for (let index = 0; index < gap.index; index++) rowPos += node.child(index).nodeSize
        const id = `row-${gap.height}`
        return Decoration.widget(rowPos, rowGapWidget(columns, gap.height), { side: -1, ignoreSelection: true, key: id, id })
      })
    })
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
      const firstRow = splitsByRows(after) && tooTall(after, this.grid.contentHeight) ? tableRows(after)[0]?.offsetHeight : undefined
      const reach = keepHeight(headingHeight(heading), firstRow ?? after.offsetHeight, this.grid)
      if (reach == null) return
      const id = `keep-${reach}`
      found.push(Decoration.node(pos, pos + node.nodeSize, { style: `padding-bottom:${reach}px;margin-bottom:-${reach}px` }, { id }))
    })
    return found
  }

  private runs(chain: ChainItem[]): Map<number, ChainItem[]> {
    const runs = new Map<number, ChainItem[]>()
    for (const item of chain) {
      if (item.after != null) runs.set(item.after, [...(runs.get(item.after) ?? []), item])
    }
    return runs
  }

  private runDecorations(runs: Map<number, ChainItem[]>): Decoration[] {
    return Array.from(runs, ([pos, items]) => {
      const id = `run-${items.map((item) => item.sheet).join('/')}`
      // After the picture's own widget, which has side -1.
      return Decoration.widget(pos + 1, runWidget(items), { side: -0.5, marks: [], ignoreSelection: true, key: id, id })
    })
  }

  /** Put a plan in place. Says whether anything changed. */
  private apply({ sheets, chain, tables, floats }: Plan): boolean {
    this.sheets = sheets
    const { view } = this
    let moved = false
    for (const { el, margin } of floats) {
      const wanted = `${margin}px`
      if (el.style.getPropertyValue('--wrap-y') === wanted) continue
      // A widget of ours, and it would be redrawn with the paragraph if this went through a transaction.
      el.style.setProperty('--wrap-y', wanted)
      moved = true
    }
    const first = chain.filter((item) => item.after == null)
    const placed = JSON.stringify(first)
    if (placed !== this.placed) {
      moved = true
      this.placed = placed
      boxes(this.chain!, first, 'div')
    }
    const runs = this.runs(chain)
    const wanted = [...this.rowDecorations(tables), ...this.keepDecorations(), ...this.runDecorations(runs)]
    const current = gapsKey.getState(view.state)!.gaps
    if (describe(wanted) !== describe(current.find())) {
      // ProseMirror hears about a moved caret on an event that may not have run yet, and a
      // redraw puts the caret back where it last knew it: that would lose an arrow key.
      view.dom.ownerDocument.dispatchEvent(new Event('selectionchange'))
      const gaps = DecorationSet.create(view.state.doc, wanted)
      view.dispatch(view.state.tr.setMeta(gapsKey, { gaps }).setMeta('addToHistory', false))
      return true
    }
    // The same runs as last time, so they are in the same order in the note.
    const items = Array.from(runs.values())
    view.dom.querySelectorAll<HTMLElement>('.page-run').forEach((run, index) => updateRun(run, items[index]))
    return moved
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
    return { pages: 1, current: 1, onChange: null, onGiveUp: null, onSettled: null }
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
