import { simplify } from './model'

/** A hand-drawn line tidied into a clean shape. */
export interface Shape {
  /** Flat [x0, y0, x1, y1, …]. A closed shape ends where it starts. */
  points: number[]
  /** Straight edges between the points (anything but a circle or oval). */
  straight: boolean
  /** A single straight line, whose far end can still be dragged about. */
  line: boolean
}

/** Smaller than this (corner to corner) is handwriting, not a shape. */
const MIN_SIZE = 28

const hypot = Math.hypot

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lengthSq = dx * dx + dy * dy
  const t = lengthSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq)) : 0
  return hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** How far, on average, the drawn points are from the nearest edge of a tidied outline. */
function meanDistance(points: number[], outline: number[]): number {
  let total = 0
  const n = points.length / 2
  for (let i = 0; i < n; i++) {
    let best = Infinity
    for (let j = 0; j + 3 < outline.length; j += 2) {
      best = Math.min(
        best,
        distanceToSegment(points[i * 2], points[i * 2 + 1], outline[j], outline[j + 1], outline[j + 2], outline[j + 3]),
      )
    }
    total += best
  }
  return total / n
}

/** The sharpest and gentlest turns along an outline, in degrees. `closed` also counts the turn at the join. */
function turns(outline: number[], closed: boolean): { least: number; most: number } {
  const n = outline.length / 2 - (closed ? 1 : 0)
  let least = 180
  let most = 0
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    const a = ((i - 1 + n) % n) * 2
    const b = i * 2
    const c = ((i + 1) % n) * 2
    const before = Math.atan2(outline[b + 1] - outline[a + 1], outline[b] - outline[a])
    const after = Math.atan2(outline[c + 1] - outline[b + 1], outline[c] - outline[b])
    let turn = Math.abs(after - before) * (180 / Math.PI)
    if (turn > 180) turn = 360 - turn
    least = Math.min(least, turn)
    most = Math.max(most, turn)
  }
  return { least, most }
}

/**
 * Work out whether a hand-drawn line was meant as a straight line, a shape
 * with straight sides (a box, a triangle, an arrow, a zigzag) or a circle or
 * oval, and if so return the tidy version. Anything else (writing, a curve,
 * a scribble) is left as it was drawn.
 */
export function recognise(raw: number[]): Shape | null {
  const n = raw.length / 2
  if (n < 2) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let length = 0
  for (let i = 0; i < n; i++) {
    const x = raw[i * 2]
    const y = raw[i * 2 + 1]
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
    if (i) length += hypot(x - raw[i * 2 - 2], y - raw[i * 2 - 1])
  }
  const width = maxX - minX
  const height = maxY - minY
  const size = hypot(width, height)
  if (size < MIN_SIZE) return null

  const sx = raw[0]
  const sy = raw[1]
  const ex = raw[n * 2 - 2]
  const ey = raw[n * 2 - 1]
  const gap = hypot(ex - sx, ey - sy)
  const closed = gap < Math.max(14, size * 0.22) && length > size * 1.8

  if (!closed) {
    // One straight line: never far from the direct route, and hardly longer than it.
    let worst = 0
    for (let i = 1; i < n - 1; i++) worst = Math.max(worst, distanceToSegment(raw[i * 2], raw[i * 2 + 1], sx, sy, ex, ey))
    if (worst <= Math.max(3.5, gap * 0.055) && length <= gap * 1.12) {
      return { points: straighten(sx, sy, ex, ey), straight: true, line: true }
    }

    // Several straight pieces joined at clear corners: an L, a zigzag, an arrow drawn in one go.
    const corners = simplify(raw, Math.max(5, size * 0.05))
    const count = corners.length / 2
    if (count >= 3 && count <= 7) {
      const fit = meanDistance(raw, corners)
      if (fit <= Math.max(1.8, size * 0.014) && turns(corners, false).least >= 30) {
        return { points: corners, straight: true, line: false }
      }
    }
    return null
  }

  // Closed: straight sides first. A drawn circle would need more corners than
  // this allows, or sits too far from them.
  const loop = simplify(raw, Math.max(5, size * 0.06))
  // The end of the line overlaps its start; keep one corner there, not two.
  let corners = loop.slice(0, -2)
  if (corners.length >= 4 && hypot(corners[0] - corners[corners.length - 2], corners[1] - corners[corners.length - 1]) < size * 0.15) {
    corners = corners.slice(0, -2)
  }
  const count = corners.length / 2
  if (count >= 3 && count <= 6) {
    let outline = [...corners, corners[0], corners[1]]
    const fit = meanDistance(raw, outline)
    if (fit <= Math.max(2.2, size * 0.018) && turns(outline, true).least >= 30) {
      if (count === 4 && isUpright(outline)) outline = box(minX, minY, width, height)
      return { points: outline, straight: true, line: false }
    }
  }

  // An oval: every point about the same (scaled) distance from the middle.
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  let rx = width / 2
  let ry = height / 2
  if (rx < 6 || ry < 6) return null
  let error = 0
  for (let i = 0; i < n; i++) error += Math.abs(hypot((raw[i * 2] - cx) / rx, (raw[i * 2 + 1] - cy) / ry) - 1)
  if (error / n > 0.11) return null
  // Nearly round is meant to be round.
  if (Math.abs(rx - ry) < Math.max(rx, ry) * 0.12) rx = ry = (rx + ry) / 2
  const points: number[] = []
  const steps = 64
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2
    points.push(cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry)
  }
  return { points, straight: false, line: false }
}

/** A line between two points, made exactly level or upright when it nearly is. */
export function straighten(ax: number, ay: number, bx: number, by: number): number[] {
  const dx = bx - ax
  const dy = by - ay
  const angle = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI)
  if (angle < 5 || angle > 175) return [ax, ay, bx, ay]
  if (Math.abs(angle - 90) < 5) return [ax, ay, ax, by]
  return [ax, ay, bx, by]
}

/** Whether every side of a four-cornered outline runs nearly level or nearly upright. */
function isUpright(outline: number[]): boolean {
  for (let i = 0; i + 3 < outline.length; i += 2) {
    const angle = Math.abs((Math.atan2(outline[i + 3] - outline[i + 1], outline[i + 2] - outline[i]) * 180) / Math.PI)
    const off = Math.min(angle % 90, 90 - (angle % 90))
    if (off > 15) return false
  }
  return true
}

function box(left: number, top: number, width: number, height: number): number[] {
  // Nearly square is meant to be square.
  if (Math.abs(width - height) < Math.max(width, height) * 0.1) {
    const side = (width + height) / 2
    left += (width - side) / 2
    top += (height - side) / 2
    width = height = side
  }
  return [left, top, left + width, top, left + width, top + height, left, top + height, left, top]
}
