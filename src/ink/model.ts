/**
 * Things that sit on top of the page rather than in the flow of text:
 * pen strokes and freely placed pictures.
 *
 * Positions are in page units (CSS pixels of the page at full size), measured
 * from the left edge of the text column and from the top of an anchor block.
 * Anchoring to a block means handwriting next to a paragraph stays next to it
 * when text is added or removed further up the page.
 */

interface Placed {
  id: string
  /** Id of the block this is anchored to. */
  a: string
  /** Left edge, from the left of the text column. */
  x: number
  /** Top edge, from the top of the anchor block (or of the document while `pin` is set). */
  y: number
  /**
   * Set when the anchor block has just been removed: `y` is then measured from
   * the top of the document until the next layout works out the new offset.
   */
  pin?: 1
  w: number
  h: number
}

export interface Stroke extends Placed {
  t: 's'
  /** Colour, or 'auto' for the page's own text colour (so it works in light and dark). */
  c: string
  /** Line thickness. */
  s: number
  /** Highlighter: see-through. */
  m?: 1
  /** A tidied shape with straight sides: the points are joined by straight lines, not smoothed. */
  g?: 1
  /** The line itself: points relative to (x, y) in half units, as "x0,y0,dx,dy,…". */
  p: string
}

export interface Picture extends Placed {
  t: 'i'
  src: string
  /**
   * How the picture sits with the text: in front of it (the default, when
   * unset), 'b' behind it, or 'w' with the text flowing around it.
   */
  l?: 'b' | 'w'
}

export type PictureLayer = 'front' | 'behind' | 'wrap'

export function layerOf(picture: Picture): PictureLayer {
  return picture.l === 'b' ? 'behind' : picture.l === 'w' ? 'wrap' : 'front'
}

/** Room left between a wrapped picture and the text beside and below it. */
export const WRAP_GAP = 14

export type Overlay = Stroke | Picture

export type Tool = 'pen' | 'marker' | 'eraser' | 'select'

export interface DrawSettings {
  tool: Tool
  /** Pen colour and thickness (an index into PEN_SIZES). */
  color: string
  size: number
  /** Highlighter colour and thickness (an index into MARKER_SIZES). */
  markerColor: string
  markerSize: number
  /** Whether a finger draws (otherwise only a pen or mouse does, and fingers scroll). */
  finger: boolean
  /** Whether holding the pen still at the end of a line tidies it into a clean shape. */
  shapes: boolean
}

export const INK_COLORS = ['auto', '#d9342b', '#d9730d', '#1f8f4e', '#2f6fdf', '#7c4ddb']
export const MARKER_COLORS = ['#ffd21f', '#63d977', '#5fb4ff', '#ff8fbd']
export const PEN_SIZES = [1.6, 2.6, 4.4]
export const MARKER_SIZES = [12, 18, 26]

export const DEFAULT_DRAW: DrawSettings = {
  tool: 'pen',
  color: 'auto',
  size: 1,
  markerColor: MARKER_COLORS[0],
  markerSize: 1,
  finger: true,
  shapes: true,
}

/** The text column of a full-size page, which handwriting is measured against. */
export const PAGE_WIDTH = 794
export const PAGE_PADDING = 84
export const COLUMN_WIDTH = PAGE_WIDTH - PAGE_PADDING * 2

const round1 = (n: number) => Math.round(n * 10) / 10

/* ---------- Points ---------- */

/** Flat [x0, y0, x1, y1, …] to the compact stored form. */
export function encodePoints(points: number[]): string {
  const out: number[] = []
  let px = 0
  let py = 0
  for (let i = 0; i < points.length; i += 2) {
    const x = Math.round(points[i] * 2)
    const y = Math.round(points[i + 1] * 2)
    out.push(x - px, y - py)
    px = x
    py = y
  }
  return out.join(',')
}

const decoded = new WeakMap<Stroke, number[]>()

/** A stroke's points, relative to its own top-left corner. */
export function pointsOf(stroke: Stroke): number[] {
  let points = decoded.get(stroke)
  if (!points) {
    points = []
    let x = 0
    let y = 0
    const parts = stroke.p.split(',')
    for (let i = 0; i + 1 < parts.length; i += 2) {
      x += Number(parts[i]) || 0
      y += Number(parts[i + 1]) || 0
      points.push(x / 2, y / 2)
    }
    decoded.set(stroke, points)
  }
  return points
}

/** Drop points that add nothing visible (Ramer–Douglas–Peucker). */
export function simplify(points: number[], tolerance = 0.35): number[] {
  const n = points.length / 2
  if (n <= 2) return points
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()!
    const ax = points[first * 2]
    const ay = points[first * 2 + 1]
    const bx = points[last * 2]
    const by = points[last * 2 + 1]
    const dx = bx - ax
    const dy = by - ay
    const length = Math.hypot(dx, dy)
    let worst = 0
    let index = -1
    for (let i = first + 1; i < last; i++) {
      // A loop that ends where it began has no line to measure from; use the distance from that point instead.
      const d =
        length > 1e-6
          ? Math.abs(dy * (points[i * 2] - ax) - dx * (points[i * 2 + 1] - ay)) / length
          : Math.hypot(points[i * 2] - ax, points[i * 2 + 1] - ay)
      if (d > worst) {
        worst = d
        index = i
      }
    }
    if (index !== -1 && worst > tolerance) {
      keep[index] = 1
      stack.push([first, index], [index, last])
    }
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i * 2], points[i * 2 + 1])
  return out
}

/** A smooth SVG path through the points (also valid for canvas `Path2D`). */
export function pathThrough(points: number[], ox = 0, oy = 0): string {
  const n = points.length / 2
  if (n === 0) return ''
  const x = (i: number) => round1(points[i * 2] + ox)
  const y = (i: number) => round1(points[i * 2 + 1] + oy)
  if (n === 1) return `M${x(0)} ${y(0)}l0.01 0`
  let d = `M${x(0)} ${y(0)}`
  for (let i = 1; i < n - 1; i++) {
    const mx = round1((points[i * 2] + points[i * 2 + 2]) / 2 + ox)
    const my = round1((points[i * 2 + 1] + points[i * 2 + 3]) / 2 + oy)
    d += `Q${x(i)} ${y(i)} ${mx} ${my}`
  }
  return `${d}L${x(n - 1)} ${y(n - 1)}`
}

/** An SVG path of straight lines from point to point. */
export function pathAlong(points: number[], ox = 0, oy = 0): string {
  const n = points.length / 2
  if (n === 0) return ''
  if (n === 1) return `M${round1(points[0] + ox)} ${round1(points[1] + oy)}l0.01 0`
  let d = ''
  for (let i = 0; i < n; i++) d += `${i ? 'L' : 'M'}${round1(points[i * 2] + ox)} ${round1(points[i * 2 + 1] + oy)}`
  // Close a shape that ends where it began, so its last corner is as crisp as the others.
  const closed = n > 2 && points[0] === points[n * 2 - 2] && points[1] === points[n * 2 - 1]
  return closed ? `${d}Z` : d
}

/** The stroke's line as an SVG path, with its corner at (ox, oy). */
export function outlineOf(stroke: Stroke, ox = 0, oy = 0): string {
  return stroke.g ? pathAlong(pointsOf(stroke), ox, oy) : pathThrough(pointsOf(stroke), ox, oy)
}

const paths = new WeakMap<Stroke, string>()

/** The stroke's path inside its own box, leaving `pad` of room for the line's thickness. */
export function strokePath(stroke: Stroke): string {
  let d = paths.get(stroke)
  if (d == null) {
    const pad = strokePad(stroke)
    d = outlineOf(stroke, pad, pad)
    paths.set(stroke, d)
  }
  return d
}

export function strokePad(stroke: Stroke): number {
  return Math.ceil(stroke.s / 2) + 1
}

/* ---------- Building strokes ---------- */

export interface StrokeStyle {
  color: string
  size: number
  marker: boolean
}

export function styleFor(settings: DrawSettings): StrokeStyle {
  if (settings.tool === 'marker') {
    return {
      marker: true,
      size: MARKER_SIZES[settings.markerSize] ?? MARKER_SIZES[1],
      color: MARKER_COLORS.includes(settings.markerColor) ? settings.markerColor : MARKER_COLORS[0],
    }
  }
  return {
    marker: false,
    size: PEN_SIZES[settings.size] ?? PEN_SIZES[1],
    color: INK_COLORS.includes(settings.color) ? settings.color : INK_COLORS[0],
  }
}

/**
 * Turn the points of a finished line (in document coordinates) into a stroke.
 * The caller fills in the anchor and converts `y` to be relative to it.
 */
export function buildStroke(id: string, raw: number[], style: StrokeStyle, straight = false): Stroke {
  // A tidied shape is already as simple as it gets, and its corners must stay exactly where they are.
  const points = straight ? raw : simplify(raw)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < points.length; i += 2) {
    minX = Math.min(minX, points[i])
    maxX = Math.max(maxX, points[i])
    minY = Math.min(minY, points[i + 1])
    maxY = Math.max(maxY, points[i + 1])
  }
  const relative = points.map((v, i) => v - (i % 2 === 0 ? minX : minY))
  const stroke: Stroke = {
    id,
    t: 's',
    a: '',
    x: round1(minX),
    y: round1(minY),
    w: round1(maxX - minX),
    h: round1(maxY - minY),
    c: style.color,
    s: style.size,
    p: encodePoints(relative),
  }
  if (style.marker) stroke.m = 1
  if (straight) stroke.g = 1
  return stroke
}

/* ---------- Hit testing ---------- */

/** Shortest distance from a point to the stroke's line. `px, py` are relative to the stroke's corner. */
export function distanceToStroke(stroke: Stroke, px: number, py: number): number {
  const points = pointsOf(stroke)
  const n = points.length / 2
  if (n === 0) return Infinity
  if (n === 1) return Math.hypot(px - points[0], py - points[1])
  let best = Infinity
  for (let i = 0; i < n - 1; i++) {
    const ax = points[i * 2]
    const ay = points[i * 2 + 1]
    const dx = points[i * 2 + 2] - ax
    const dy = points[i * 2 + 3] - ay
    const lengthSq = dx * dx + dy * dy
    const t = lengthSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq)) : 0
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)))
  }
  return best
}

/** Whether a point lies inside a closed loop given as flat [x0, y0, x1, y1, …]. */
export function insideLoop(loop: number[], x: number, y: number): boolean {
  let inside = false
  const n = loop.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = loop[i * 2]
    const yi = loop[i * 2 + 1]
    const xj = loop[j * 2]
    const yj = loop[j * 2 + 1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** How much of an object a lasso loop encloses, from 0 to 1. `left, top` are the object's position. */
export function enclosedShare(object: Overlay, left: number, top: number, loop: number[]): number {
  if (object.t === 'i') {
    const cx = left + object.w / 2
    const cy = top + object.h / 2
    return insideLoop(loop, cx, cy) ? 1 : 0
  }
  // Measure along the line rather than counting its points: a long straight
  // stroke may be stored as just its two ends.
  const points = pointsOf(object)
  const n = points.length / 2
  if (!n) return 0
  let hits = 0
  let samples = 0
  const check = (x: number, y: number) => {
    samples++
    if (insideLoop(loop, left + x, top + y)) hits++
  }
  for (let i = 0; i < n - 1; i++) {
    const ax = points[i * 2]
    const ay = points[i * 2 + 1]
    const dx = points[i * 2 + 2] - ax
    const dy = points[i * 2 + 3] - ay
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 4))
    for (let k = 0; k < steps; k++) check(ax + (dx * k) / steps, ay + (dy * k) / steps)
  }
  check(points[(n - 1) * 2], points[(n - 1) * 2 + 1])
  return hits / samples
}

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

export function unionBox(boxes: Box[]): Box | null {
  if (!boxes.length) return null
  return boxes.reduce((a, b) => ({
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  }))
}
