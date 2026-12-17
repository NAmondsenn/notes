import { PAGE_WIDTH } from '../ink/model'

/** How much larger Notes looks on a wide screen at normal browser zoom. */
export const WIDE_ZOOM = 1.2

/** The screens that get it: wide, and not already magnified by a high pixel ratio or browser zoom. Keep in step with styles.css. */
export const WIDE_QUERY = '(min-width: 1600px) and (max-resolution: 1dppx)'

export function isWideScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches
}

/** The zoom that styles.css applies to the bars, menus and dialogs right now (1 when none). */
export function uiZoom(): number {
  if (typeof document === 'undefined') return 1
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom'))
  return value > 0 ? value : 1
}

/**
 * A fixed-position box inside a zoomed element is placed in that element's own units, so a
 * position worked out on the screen has to be divided by the zoom.
 */
export function inZoomUnits(position: { left: number; top: number }, zoom: number): { left: number; top: number } {
  if (!(zoom > 0) || zoom === 1) return position
  return { left: position.left / zoom, top: position.top / zoom }
}

/**
 * How much the page is scaled for the room it is shown in. A full-size page (handwriting,
 * free pictures, pages view) shrinks to fit a small screen. On a wide screen every page grows
 * to `grow` (1.2) once there is room for all of it, and never part of the way.
 */
export function fitScale(room: number, shrink: boolean, grow = 1): number {
  const natural = room / PAGE_WIDTH
  if (grow > 1 && natural >= grow) return grow
  if (!shrink) return 1
  return Math.round(Math.min(1, Math.max(0.2, natural)) * 1000) / 1000
}
