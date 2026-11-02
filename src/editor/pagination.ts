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
  /** How far handwriting reaches below the block it is anchored to, and all the wrapped pictures end to end. */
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
  hostTop: number
  /** How far down the paragraph it was put. */
  offset: number
  /** Its height on the page, with the space kept clear below it. */
  height: number
  /** Its width on the page, with the space kept clear beside it. */
  width: number
  side: 'left' | 'right'
}

export interface PlacedPicture {
  pos: number
  /** The top and bottom of the room the float takes up, margin included. */
  top: number
  bottom: number
  /** The margin that puts the picture where it belongs in that room. */
  margin: number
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
export function buildChain({ grid, columnTop, sheets, spare = true, omit, short, pictures = [] }: {
  grid: SheetGrid
  /** The top of the text column. */
  columnTop: number
  sheets: number
  /** One past the last sheet, so a new line can't run off the end before the next measure. Not on paper, where it would be a blank page. */
  spare?: boolean
  /** Gaps to leave out, because a block too tall for a sheet runs through them. */
  omit?: ReadonlySet<number>
  /** Gaps that start late, because a block runs into them and ends there. */
  short?: ReadonlyMap<number, number>
  pictures?: readonly Pick<PlacedPicture, 'pos' | 'top' | 'bottom'>[]
}): ChainItem[] {
  const wanted = Number.isNaN(sheets) ? 1 : sheets
  const count = Math.min(spare ? wanted + 1 : wanted - 1, MAX_SHEETS)
  const chain: ChainItem[] = []
  let after: number | null = null
  let y = columnTop
  let next = 0
  for (let sheet = 0; sheet < count; sheet++) {
    if (omit?.has(sheet)) continue
    const top = toLayoutUnits(short?.get(sheet) ?? grid.contentBottom(sheet))
    while (next < pictures.length && top >= pictures[next].bottom) {
      after = pictures[next].pos
      // A picture crossing the gap before this one was pushed below it, so the run starts there.
      y = Math.max(pictures[next].top, y)
      next++
    }
    const gap = toLayoutUnits(grid.contentTop(sheet + 1)) - top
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
  /** Its place in the note, to go through it in order with wrapped pictures. */
  pos?: number
  /** Where the block would start: the bottom of whatever comes before it. */
  top: number
  height: number
  /** Where it ends in the layout as it stands, which may be a long way from where it belongs. */
  bottom?: number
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

/** A float placed so far: what it takes up, and how far in from its side of the column it reaches. */
type Taken = PlacedPicture & { side: WrappedPicture['side']; reach: number }

/** How far floats still present at `y` reach in from one side. */
function reachAt(y: number, side: WrappedPicture['side'], taken: readonly Taken[]): number {
  return Math.max(0, ...taken.filter((float) => float.side === side && float.bottom > y).map((float) => float.reach))
}

/**
 * The first height at or below `floor` where a float this wide has room beside those before it.
 * A float wider than the column has no room beside anything, and sits below everything instead.
 */
function roomFor(width: number, columnWidth: number, floor: number, taken: readonly Taken[]): number {
  const free = (y: number) => {
    const used = reachAt(y, 'left', taken) + reachAt(y, 'right', taken)
    return used === 0 || used + width <= columnWidth
  }
  let y = floor
  // Each step passes the bottom of a float, so there can't be more steps than floats.
  for (let step = 0; step < taken.length && !free(y); step++) {
    y = Math.min(...taken.map((float) => float.bottom).filter((bottom) => bottom > y))
  }
  return y
}

/**
 * Where a wrapped picture goes, following the rules for floats: no higher than a float before
 * it, and beside those before it only if each is out of its way. A float takes up everything
 * from the top of its margin to the bottom of the picture and can't overlap a gap, so its
 * margin is worked out from the sheet it ends up on, not from the top of its paragraph.
 */
function placePicture({ pos, hostTop, offset, height, width, side }: WrappedPicture, columnWidth: number, taken: readonly Taken[], grid: SheetGrid): Taken {
  const floor = Math.max(hostTop, ...taken.map((float) => float.top))
  const room = roomFor(width, columnWidth, floor, taken)
  let sheet = grid.sheetAt(room)
  if (room >= grid.contentBottom(sheet)) sheet++
  const first = sheet
  let at = Math.max(hostTop + offset, room)
  for (let step = 0; step < MAX_SHEETS && at + height > grid.contentBottom(sheet) && at > grid.contentTop(sheet); step++) {
    // Text below a gap has moved down by the gap, and a picture crossing it starts the next sheet.
    at = at >= grid.contentBottom(sheet) ? at + grid.band : grid.contentTop(sheet + 1)
    sheet++
  }
  const top = sheet === first ? room : Math.max(room, grid.contentTop(sheet))
  return { pos, top, bottom: at + height, margin: at - top, side, reach: reachAt(top, side, taken) + width }
}

/** Where a block goes when the one before it moves: as far below it as it is now, stepping over a gap. */
function followOn(top: number, previous: { end: number; bottom: number }, grid: SheetGrid): number {
  const moved = top + previous.end - previous.bottom
  if (moved === top) return top
  const foot = grid.contentBottom(grid.sheetAt(previous.end))
  return previous.end < foot && moved >= foot ? moved + grid.band : moved
}

interface Placement {
  /** Gaps left out, because a block runs through them. */
  omit: Set<number>
  /** Gaps that start late, because a block ends inside them. */
  short: Map<number, number>
  /** Row gaps, a list for each block. */
  splits: RowGap[][]
  /** Wrapped pictures, in the order given. */
  placed: PlacedPicture[]
}

/**
 * Where blocks too tall for a sheet and wrapped pictures go.
 *
 * A float can't be overlapped by a table, a picture or anything else that is laid out as a
 * unit, so such a block is pushed down until it fits. If it can never fit it goes past
 * the whole chain, and takes the rest of the note with it. So the gaps it runs through are
 * left out, one it ends inside starts late, and a table gets row gaps instead.
 *
 * Everything is worked out top-down, each from where the one before it really ends rather than
 * from where it happens to be now. Otherwise each measure could only place one of them.
 * A table also has to wait below any picture hanging over from before it.
 */
export function placeUnits(blocks: readonly TallBlock[], grid: SheetGrid, pictures: readonly WrappedPicture[] = [], columnWidth = 0): Placement {
  const omit = new Set<number>()
  const short = new Map<number, number>()
  const splits: RowGap[][] = blocks.map(() => [])
  const taken: Taken[] = []
  let previous: { end: number; bottom: number } | null = null

  const units = [...blocks.map((block, index) => ({ pos: block.pos ?? 0, index, block })), ...pictures.map((picture) => ({ pos: picture.pos, index: 0, picture }))]
  for (const unit of units.sort((a, b) => a.pos - b.pos)) {
    if ('picture' in unit && unit.picture) {
      const moved = previous ? previous.end - previous.bottom : 0
      taken.push(placePicture({ ...unit.picture, hostTop: unit.picture.hostTop + moved }, columnWidth, taken, grid))
      continue
    }
    const { block, index } = unit as { block: TallBlock; index: number }
    const flow = previous ? followOn(block.top, previous, grid) : block.top
    const wanted = Math.max(flow, ...taken.filter((float) => float.bottom > flow).map((float) => float.bottom))
    const sheet = grid.sheetAt(wanted)
    const firstRow = block.rows?.[0]
    const fits = firstRow ? wanted + firstRow.bottom <= grid.contentBottom(sheet) : wanted <= grid.contentTop(sheet) + 1
    const first = fits ? sheet : sheet + 1
    const start = Math.max(wanted, grid.contentTop(first))
    const placed = block.rows?.map((row) => ({ top: row.top + start, bottom: row.bottom + start })) ?? []
    const gaps = rowGaps(placed, grid)
    // Row gaps include the space left at the foot of each sheet, so the end is only known from them.
    const end = start + block.height + gaps.reduce((total, gap) => total + gap.height, 0)
    // A block's real bottom can be a fraction past the reading, and touching a gap would push it all away.
    for (let gap = first; gap < first + MAX_SHEETS && grid.contentBottom(gap) < end + 1; gap++) {
      if (end + 1 < grid.contentTop(gap + 1)) short.set(gap, end + 1)
      else omit.add(gap)
    }
    splits[index] = gaps
    previous = { end, bottom: block.bottom ?? end }
  }
  return { omit, short, splits, placed: taken.map(({ pos, top, bottom, margin }) => ({ pos, top, bottom, margin })) }
}

/** Where blocks too tall for a sheet go, with no pictures to think of. */
export const tallRuns = (blocks: readonly TallBlock[], grid: SheetGrid, pictures?: readonly WrappedPicture[], columnWidth?: number) =>
  placeUnits(blocks, grid, pictures, columnWidth)

/** Where wrapped pictures go, with no tall blocks to think of. */
export const placePictures = (pictures: readonly WrappedPicture[], columnWidth: number, grid: SheetGrid) =>
  placeUnits([], grid, pictures, columnWidth).placed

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

/** Somewhere the page has been pushed down, by a gap, or pulled up, by a capped picture. */
export interface Cut {
  /** Everything at or below this height has been moved. */
  at: number
  by: number
}

/**
 * A height on the page as it would be with no sheets. This is sums on what has already been
 * read, so unlike taking the gaps out it can run on the edit path: no reflow, and no scroll.
 */
export function withoutCuts(y: number, cuts: readonly Cut[]): number {
  return cuts.reduce((plain, cut) => (cut.at <= y + 0.5 ? plain - cut.by : plain), y)
}
