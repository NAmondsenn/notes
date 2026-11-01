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

/**
 * The most sheets a note can honestly need. `height` must be measured with the gaps
 * taken out: a block squeezed beside a gap grows taller, so a height read with the gaps
 * in place rises along with the very thing this limit is there to stop.
 */
export function sheetLimit({ columnTop, height, inkReach, grid }: {
  columnTop: number
  /** The height of the note with no gaps in it. */
  height: number
  /** How far handwriting reaches below the block it is anchored to. */
  inkReach: number
  grid: SheetGrid
}): number {
  const natural = columnTop + height + inkReach
  // Blocks only move on when they don't fit, so any two sheets in a row hold more than one
  // sheet's worth. The worst honest note therefore takes twice its own height.
  return Math.min(MAX_SHEETS, Math.ceil((2 * natural) / grid.contentHeight) + 4)
}

/**
 * The browser keeps lengths in 64ths of a pixel and drops what is left over. Heights
 * that aren't whole 64ths would come up a little short on every sheet, and over
 * a hundred sheets that adds up to pixels off the grid.
 */
const toLayoutUnits = (px: number) => Math.round(px * 64) / 64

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
    const top = toLayoutUnits(grid.contentBottom(sheet))
    while (next < pictures.length && top >= pictures[next].bottom) {
      after = pictures[next].pos
      // A picture crossing the gap before this one was pushed below it, so the run starts there.
      y = Math.max(pictures[next].top, y)
      next++
    }
    const gap = toLayoutUnits(grid.band)
    chain.push({ sheet, spacer: top - y, gap, after })
    y = top + gap
  }
  return chain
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

export interface TallBlock {
  /** Where the block would start: the bottom of whatever comes before it. */
  top: number
  height: number
  /** For a table, which can split between rows: where they are, measured from its top. */
  rows?: readonly Row[]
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
    const contentTop = grid.contentTop(sheet)
    // Coming off the end of a row that ran over a sheet, a row can land in the margin.
    const inMargin = top < contentTop - 1
    if (!inMargin && (row.bottom + shift <= grid.contentBottom(sheet) || top <= contentTop + 1)) return
    const height = (inMargin ? contentTop : grid.contentTop(sheet + 1)) - top
    gaps.push({ index, height })
    shift += height
  })
  return gaps
}

/**
 * Where blocks too tall for a sheet go.
 *
 * A float can't be overlapped by a table, a picture or anything else that is
 * laid out as a unit, so such a block is pushed down until it fits. If it can
 * never fit it goes past the whole chain, and takes the rest of the note with it.
 * So the gaps it runs through are left out (`omit`), and a table gets row gaps
 * instead (`splits`, one list for each block).
 */
export function tallRuns(blocks: readonly TallBlock[], grid: SheetGrid): { omit: Set<number>; splits: RowGap[][] } {
  const omit = new Set<number>()
  const splits = blocks.map((block) => {
    const sheet = grid.sheetAt(block.top)
    const firstRow = block.rows?.[0]
    const fits = firstRow ? block.top + firstRow.bottom <= grid.contentBottom(sheet) : block.top <= grid.contentTop(sheet) + 1
    const first = fits ? sheet : sheet + 1
    const start = Math.max(block.top, grid.contentTop(first))
    const placed = block.rows?.map((row) => ({ top: row.top + start, bottom: row.bottom + start })) ?? []
    const gaps = rowGaps(placed, grid)
    // Row gaps include the space left at the foot of each sheet, so the end is only known from them.
    const end = start + block.height + gaps.reduce((total, gap) => total + gap.height, 0)
    // A table's real bottom can be a fraction past the reading, and touching a gap would push it all away.
    for (let gap = first; grid.contentBottom(gap) < end + 1; gap++) omit.add(gap)
    return gaps
  })
  return { omit, splits }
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
