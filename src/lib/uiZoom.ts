import { PAGE_WIDTH } from '../ink/model'

/** How much larger Notes looks on a wide screen at normal browser zoom. */
export const WIDE_ZOOM = 1.2

/** The screens that get it: wide, and not already magnified by a high pixel ratio or browser zoom. Keep in step with styles.css. */
export const WIDE_QUERY = 'screen and (min-width: 1600px) and (max-resolution: 1dppx)'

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
 * Where scrollbar-gutter is not supported, a page that has grown stays grown until the room is
 * this much short, so that a scrollbar coming and going (up to about 17px) cannot flip it
 * between sizes on every frame. Where it is supported the canvas keeps room for the scrollbar
 * and no slack is needed (a page never overflows its canvas by more than a pixel).
 */
export const GROW_SLACK = 24

export function growSlack(): number {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('scrollbar-gutter', 'stable') ? 0 : GROW_SLACK
}

/**
 * How much the page is scaled for the room it is shown in. A full-size page (handwriting,
 * free pictures, pages view) shrinks to fit a small screen. On a wide screen every page grows
 * to `grow` (1.2) once there is room for all of it, and never part of the way. `current` is
 * the scale it has now: a grown page gives up only when the room is `slack` short.
 */
export function fitScale(room: number, shrink: boolean, grow = 1, current = 1, slack = GROW_SLACK): number {
  const natural = room / PAGE_WIDTH
  const needed = grow - (current === grow ? slack / PAGE_WIDTH : 0)
  if (grow > 1 && natural >= needed) return grow
  if (!shrink) return 1
  return Math.round(Math.min(1, Math.max(0.2, natural)) * 1000) / 1000
}

/** The page zoom's steps, as Word has them, for the - and + buttons in the top bar. */
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]

/** A kept zoom, made safe: anything unreadable is 100%, anything else within the steps. */
export function clampZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  return Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], Math.max(ZOOM_STEPS[0], value))
}

/** The next step in or out from `zoom` (which may sit between steps). */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const z = clampZoom(zoom)
  if (direction > 0) return ZOOM_STEPS.find((s) => s > z + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
  return [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? ZOOM_STEPS[0]
}
