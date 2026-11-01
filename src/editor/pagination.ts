/**
 * The sums behind pages view. Everything here is plain numbers in layout pixels
 * (the page at full size, before any fit-to-screen scaling), measured down from
 * the top of the first sheet, so none of it needs a browser.
 *
 * The view works by floats: empty floats sit on the sheet grid, and the browser
 * steps lines of text around them. Nothing is added to the note or to a paragraph.
 */

export interface GridOptions {
  /** A sheet's height. */
  height: number
  /** The space between two sheets on screen. */
  gap: number
  marginTop: number
  /** The room for text on a sheet. */
  contentHeight: number
}

export interface SheetGrid extends GridOptions {
  /** From the top of one sheet to the top of the next. */
  period: number
  /** From the foot of the text on one sheet to the top of the text on the next. */
  band: number
  contentTop(sheet: number): number
  contentBottom(sheet: number): number
  /** The sheet a point is on. A point in the gap between sheets counts as the next one. */
  sheetAt(y: number): number
}

/**
 * A4 at 96 dpi is 793.7 by 1122.52 px. Sheets are drawn at 794 by 1123, but the
 * room for text has to be the real figure or page counts drift from print.
 */
const A4: GridOptions = { height: 1123, gap: 24, marginTop: 96, contentHeight: 930.52 }

export function sheetGrid(options: Partial<GridOptions> = {}): SheetGrid {
  const { height, gap, marginTop, contentHeight } = { ...A4, ...options }
  const period = height + gap
  const contentTop = (sheet: number) => sheet * period + marginTop
  return {
    height,
    gap,
    marginTop,
    contentHeight,
    period,
    band: period - contentHeight,
    contentTop,
    contentBottom: (sheet) => contentTop(sheet) + contentHeight,
    sheetAt: (y) => Math.max(0, Math.floor((y + gap) / period)),
  }
}

/**
 * The most sheets the view will ever lay out. A note past this is too long for it,
 * and the chain must stay short enough for the browser to work with.
 */
export const MAX_SHEETS = 1000

/** How many sheets it takes to reach `bottom`. */
export function sheetsFor(bottom: number, grid: SheetGrid): number {
  return grid.sheetAt(bottom - 0.01) + 1
}

/** The most sheets a note can honestly need, worked out without looking at where it landed. */
export function sheetLimit({ columnTop, blockHeight, blocks, inkReach, grid }: {
  columnTop: number
  /** The heights of all the top-level blocks, added up. */
  blockHeight: number
  blocks: number
  /** How far handwriting reaches below the block it is anchored to. */
  inkReach: number
  grid: SheetGrid
}): number {
  // Space between blocks isn't in their heights, and this is generous enough for any of it.
  const natural = columnTop + blockHeight + blocks * 24 + inkReach
  // Blocks only move on when they don't fit, so any two sheets in a row hold more than one
  // sheet's worth. The worst honest note therefore takes twice its own height.
  return Math.min(MAX_SHEETS, Math.ceil((2 * natural) / grid.contentHeight) + 4)
}

export interface WrappedPicture {
  /** The document position of the paragraph it sits in. */
  pos: number
  /** The top of that paragraph. */
  top: number
  /** Where the bottom of the picture would be. */
  bottom: number
}

export interface ChainItem {
  /** The sheet this gap is at the foot of. */
  sheet: number
  /** The zero-width float that holds the gap down. */
  spacer: number
  /** The float that keeps text out of the space between two sheets. */
  gap: number
  /** The wrapped picture this has to follow in the source, or null to come before the note. */
  after: number | null
}

/**
 * The floats for a note, in source order.
 *
 * CSS doesn't let a float sit higher than any float before it in the source. So
 * a chain placed entirely before the note would send every wrapped picture to the
 * end of the chain: gaps below a picture have to come after it.
 */
export function buildChain({ grid, columnTop, sheets, omit, pictures = [] }: {
  grid: SheetGrid
  /** The top of the text column. */
  columnTop: number
  sheets: number
  /** Gaps to leave out, because a block too tall for a sheet runs through them. */
  omit?: ReadonlySet<number>
  pictures?: readonly WrappedPicture[]
}): ChainItem[] {
  const wanted = Number.isNaN(sheets) ? 1 : sheets
  // One past the last sheet, so a new line can't run off the end before the next measure.
  const count = Math.min(wanted + 1, MAX_SHEETS)
  const chain: ChainItem[] = []
  let after: number | null = null
  let y = columnTop
  let next = 0
  for (let sheet = 0; sheet < count; sheet++) {
    if (omit?.has(sheet)) continue
    const top = grid.contentBottom(sheet)
    while (next < pictures.length && top >= pictures[next].bottom) {
      after = pictures[next].pos
      // A picture crossing the gap before this one was pushed below it, so the run starts there.
      y = Math.max(pictures[next].top, y)
      next++
    }
    chain.push({ sheet, spacer: top - y, gap: grid.band, after })
    y = top + grid.band
  }
  return chain
}

export interface TallBlock {
  /** Where the block would start: the bottom of whatever comes before it. */
  top: number
  height: number
  /** For a table, which can split between rows and so needn't start a new sheet. */
  firstRow?: number
}

/**
 * The gaps that blocks too tall for a sheet run through.
 *
 * A float can't be overlapped by a table, a picture or anything else that is
 * laid out as a unit, so such a block is pushed down until it fits. If it can
 * never fit it goes past the whole chain, and takes the rest of the note with it.
 */
export function tallRuns(blocks: readonly TallBlock[], grid: SheetGrid): Set<number> {
  const omit = new Set<number>()
  for (const block of blocks) {
    const sheet = grid.sheetAt(block.top)
    const fits =
      block.firstRow == null
        ? block.top <= grid.contentTop(sheet) + 1
        : block.top + block.firstRow <= grid.contentBottom(sheet)
    const first = fits ? sheet : sheet + 1
    let end = (fits ? block.top : grid.contentTop(first)) + block.height
    for (let gap = first; grid.contentBottom(gap) < end; gap++) {
      omit.add(gap)
      // A table that splits gets the space back as a gap between its rows.
      if (block.firstRow != null) end += grid.band
    }
  }
  return omit
}

export interface Row {
  top: number
  bottom: number
}

export interface RowGap {
  /** The row that moves to the next sheet. */
  index: number
  height: number
}

/**
 * Where a table too tall for a sheet splits. `rows` are where the rows would be
 * with no gaps. A row is never cut in half, unless it is taller than a sheet itself.
 */
export function rowGaps(rows: readonly Row[], grid: SheetGrid): RowGap[] {
  const gaps: RowGap[] = []
  let shift = 0
  rows.forEach((row, index) => {
    const top = row.top + shift
    const sheet = grid.sheetAt(top)
    if (row.bottom + shift <= grid.contentBottom(sheet) || top <= grid.contentTop(sheet) + 1) return
    const height = grid.contentTop(sheet + 1) - top
    gaps.push({ index, height })
    shift += height
  })
  return gaps
}

/** Room left below a heading for the space between it and the next block. */
const KEEP_SPACE = 12

/**
 * How far a heading's unbreakable box has to reach to stay with a picture or
 * table after it, or null if the two could never share a sheet.
 */
export function keepHeight(heading: number, next: number, grid: SheetGrid): number | null {
  const reach = next + KEEP_SPACE
  return heading + reach > grid.contentHeight ? null : reach
}
