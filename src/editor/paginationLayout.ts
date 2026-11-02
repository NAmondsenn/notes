import type { Row, TallBlock } from './pagination'

/**
 * Reading the page for pages view. Everything here is in layout px, from offsets rather
 * than screen rectangles, so a page scaled to fit a phone reads the same as a full-size one.
 */

/**
 * Everything laid out as a unit, which a float pushes down rather than wraps around.
 * Code blocks aren't here: the view makes them ordinary blocks, so their lines step around gaps.
 */
const UNITS = "img:not(.wrap-float), table, h1, h2, h3, .pages-whole, .math-block, ul[data-type='taskList'] > li"

/** No page nests deeper, and a walk up it must end whatever it finds. */
const MAX_DEPTH = 200

/** The distance from the top of `ancestor`. */
export function layoutTop(el: HTMLElement, ancestor: HTMLElement): number {
  let top = 0
  let at: HTMLElement | null = el
  for (let depth = 0; depth < MAX_DEPTH && at && at !== ancestor; depth++) {
    top += at.offsetTop
    at = at.offsetParent as HTMLElement | null
  }
  return top
}

/**
 * Run something with the gaps taken out, for a moment inside a frame, so nothing is painted
 * without them. Whatever it reads is as it would be with the view off, the gaps being what
 * can inflate a block's height or move a block. This reflows the note, so it is for reads
 * that are worth that, and never for the edit path.
 */
export function withoutGaps<T>(wrap: HTMLElement, read: () => T): T {
  if (wrap.hasAttribute('data-measuring')) return read()
  // The note gets shorter for a moment, and the browser would scroll to fit.
  const canvas = wrap.closest('.canvas')
  const scrollTop = canvas?.scrollTop ?? 0
  wrap.setAttribute('data-measuring', '')
  try {
    return read()
  } finally {
    wrap.removeAttribute('data-measuring')
    if (canvas) canvas.scrollTop = scrollTop
  }
}

/** Read the page as it would be with no sheets, by taking the gaps out for a moment. */
export function gapFree<T>(dom: Element, read: () => T): T {
  const wrap = dom.closest<HTMLElement>('.doc-wrap')
  return wrap ? withoutGaps(wrap, read) : read()
}

/** The rows of a table, leaving out the gaps put between them. */
export function tableRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.rows).filter((row) => !row.classList.contains('pages-row-gap'))
}

function gapRowsHeight(table: HTMLTableElement): number {
  let height = 0
  for (const row of Array.from(table.rows)) if (row.classList.contains('pages-row-gap')) height += row.offsetHeight
  return height
}

/** A table splits between rows, unless ink is anchored to it. */
export const splitsByRows = (el: HTMLElement): el is HTMLTableElement =>
  el instanceof HTMLTableElement && !el.classList.contains('pages-whole')

const isHeading = (el: Element) => /^H[1-3]$/.test(el.tagName)

/** A heading's box reaches below its text to stay with what follows. This is the text alone. */
export function headingHeight(el: HTMLElement): number {
  return el.offsetHeight - (parseFloat(getComputedStyle(el).paddingBottom) || 0)
}

/** The height of a block as it would be with no gaps or reach added. */
export function blockHeight(el: HTMLElement): number {
  if (el instanceof HTMLTableElement) return el.offsetHeight - gapRowsHeight(el)
  return isHeading(el) ? headingHeight(el) : el.offsetHeight
}

export function tooTall(el: HTMLElement, contentHeight: number): boolean {
  return el.offsetHeight > contentHeight && blockHeight(el) > contentHeight
}

/**
 * Where a table's rows are, from its top, with the gaps between them taken out. From their
 * offsets rather than adding up heights: those are rounded, and it adds up to a row in a long table.
 */
function naturalRows(table: HTMLTableElement): Row[] {
  let gaps = 0
  const rows: Row[] = []
  for (const row of Array.from(table.rows)) {
    if (row.classList.contains('pages-row-gap')) gaps += row.offsetHeight
    else rows.push({ top: row.offsetTop - gaps, bottom: row.offsetTop - gaps + row.offsetHeight })
  }
  return rows
}

/**
 * Where a block starts when nothing pushes it: under what comes before it, past the margin
 * between them. A block that hasn't been pushed is simply where it is, which is exact.
 */
function flowTop(el: HTMLElement, page: HTMLElement): number {
  const actual = layoutTop(el, page)
  const before = el.previousElementSibling as HTMLElement | null
  const above = before ? layoutTop(before, page) + blockHeight(before) : layoutTop(el.parentElement!, page)
  const flow = above + (parseFloat(getComputedStyle(el).marginTop) || 0)
  return Math.abs(actual - flow) <= 2 ? actual : flow
}

/** The blocks too tall for a sheet, in order, with the elements they came from. */
export function readTallBlocks(dom: HTMLElement, page: HTMLElement, contentHeight: number, position: (el: HTMLElement) => number) {
  const found: { el: HTMLElement; block: TallBlock }[] = []
  let last: HTMLElement | null = null
  for (const el of Array.from(dom.querySelectorAll<HTMLElement>(UNITS))) {
    if (last?.contains(el) || !tooTall(el, contentHeight)) continue
    last = el
    const rows = splitsByRows(el) ? naturalRows(el) : undefined
    found.push({ el, block: { pos: position(el), top: flowTop(el, page), height: blockHeight(el), bottom: layoutTop(el, page) + el.offsetHeight, rows } })
  }
  return found
}
