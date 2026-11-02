import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { Editor } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection, type Transaction } from '@tiptap/pm/state'
import {
  BringToFront,
  Crop,
  Move,
  Pilcrow,
  SendToBack,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash2,
  WrapText,
} from 'lucide-react'
import { cx, useLatest } from '../lib/util'
import { gapFree } from '../editor/paginationLayout'
import { anchorTops, newId, overlayOf, placeWrapped, setOverlay } from './extension'
import { eachHost, measure, measureHosts, type Block, type Layout } from './layout'
import { recognise, straighten, type Shape } from './shapes'
import {
  buildStroke,
  distanceToStroke,
  enclosedShare,
  layerOf,
  pathAlong,
  pathThrough,
  strokePad,
  strokePath,
  styleFor,
  unionBox,
  type Box,
  type DrawSettings,
  type Overlay,
  type Picture,
  type PictureLayer,
  type Stroke,
  type StrokeStyle,
} from './model'

/** A picture that sits in the text and is currently selected there. */
interface InlinePicture {
  pos: number
  box: Box
  src: string
}

export interface EditRequest {
  src: string
  /** Called with the edited picture and its size in pixels. */
  apply: (src: string, size: { w: number; h: number }) => void
}

export interface InkState {
  /** Whether the note has any handwriting or free pictures. */
  has: boolean
  /** How far down the page they reach. */
  bottom: number
}

interface InkLayerProps {
  editor: Editor
  /** The page element; the pen works anywhere on it. */
  page: HTMLElement | null
  drawing: boolean
  settings: DrawSettings
  readOnly: boolean
  /** A pen touched the page. Drawing should turn on, and fingers go back to scrolling. */
  /** A pen touched the page, at this height on the screen. */
  onPen: (y: number) => void
  /** Pages view is on: a picture's place can't be worked out from the page while it has gaps in it. */
  pages: boolean
  /** Something tried to move a picture while pages view is on. */
  onMoveRefused: () => void
  onState: (state: InkState) => void
  onEditPicture: (request: EditRequest) => void
}

type Corner = 'nw' | 'ne' | 'sw' | 'se'

type Gesture =
  | {
      kind: 'stroke'
      pointer: number
      points: number[]
      style: StrokeStyle
      /** Timer for "the pen has stopped moving", and where on the screen it stopped. */
      hold: number
      rest: [number, number]
      /** Set once the line has been tidied into a shape; it is what gets kept. */
      shape: Shape | null
    }
  | { kind: 'erase'; pointer: number; gone: Set<string>; x: number; y: number }
  | { kind: 'lasso'; pointer: number; points: number[] }
  | {
      kind: 'move'
      pointer: number
      x: number
      y: number
      dx: number
      dy: number
      /** Where the thing being moved was when the drag began. */
      start: Box | null
      /** Set when one wrapped picture is being dragged: the text re-flows as it moves. */
      wrap: Picture | null
      /** Pressed on words lying over a picture behind them: without a drag, it was a click on the words. */
      through: boolean
      /** Where on the screen the press was, and whether the pointer has since moved far enough to count as a drag. */
      cx: number
      cy: number
      dragging: boolean
    }
  | { kind: 'resize'; pointer: number; corner: Corner; x: number; y: number; start: Box; inline: boolean; box: Box }

const NOTHING: ReadonlySet<string> = new Set()
const EMPTY_LAYOUT: Layout = { scale: 1, width: 0, blocks: [], tops: new Map() }
const round1 = (n: number) => Math.round(n * 10) / 10
/** How close (in page units) an edge has to be to a guide before it snaps to it. */
const SNAP = 6
/** How far (in screen pixels) the pointer has to travel before a press becomes a drag. */
const SLOP = 3
/** How long the pen has to rest at the end of a line (and how still, in screen pixels) for it to be tidied. */
const HOLD_MS = 550
/** Pen colour used for "black" when writing on a picture. */
const PICTURE_INK = '#1d1d1b'
const HOLD_SLOP = 4

/** Where a picture that sits in the text can be put across the page. */
const SIDES: { id: 'left' | 'center' | 'right'; hint: string; icon: typeof Crop }[] = [
  { id: 'left', hint: 'Put the picture on the left', icon: TextAlignStart },
  { id: 'center', hint: 'Centre the picture', icon: TextAlignCenter },
  { id: 'right', hint: 'Put the picture on the right', icon: TextAlignEnd },
]

const LAYERS: { id: PictureLayer; name: string; hint: string; icon: typeof Crop }[] = [
  { id: 'front', name: 'In front', hint: 'In front of the text', icon: BringToFront },
  { id: 'behind', name: 'Behind', hint: 'Behind the text', icon: SendToBack },
  { id: 'wrap', name: 'Wrap', hint: 'The text flows around the picture', icon: WrapText },
]

/** Whether the pointer is on actual lettering, as opposed to blank space in or around a line. */
function overText(x: number, y: number): boolean {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y)
    node = position?.offsetNode ?? null
    offset = position?.offset ?? 0
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y)
    node = range?.startContainer ?? null
    offset = range?.startOffset ?? 0
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return false
  const range = document.createRange()
  range.setStart(node, Math.max(0, offset - 1))
  range.setEnd(node, Math.min(node.textContent?.length ?? 0, offset + 1))
  return Array.from(range.getClientRects()).some((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top && y <= r.bottom)
}

function sameBoxes(a: ReadonlyMap<string, Box>, b: ReadonlyMap<string, Box>): boolean {
  if (a.size !== b.size) return false
  for (const [id, box] of a) {
    const other = b.get(id)
    if (!other) return false
    if ((['left', 'top', 'right', 'bottom'] as const).some((k) => Math.abs(box[k] - other[k]) > 0.01)) return false
  }
  return true
}

const NO_FLOATS: ReadonlyMap<string, Box> = new Map()
const NO_GUIDES: number[] = []
/** Marks a drag that moves nothing in this layer (a wrapped picture is moved by the editor). */
const STILL = { dx: 0, dy: 0 }
/** Things in the text that keep their own clicks even when a picture lies behind them. */
const OWN_CLICKS = 'a, img, table, hr, input, textarea, button'

function sameLayout(a: Layout, b: Layout): boolean {
  if (a.scale !== b.scale || a.width !== b.width || a.blocks.length !== b.blocks.length || a.tops.size !== b.tops.size) {
    return false
  }
  for (let i = 0; i < a.blocks.length; i++) {
    const x = a.blocks[i]
    const y = b.blocks[i]
    if (x.pos !== y.pos || x.bid !== y.bid || Math.abs(x.top - y.top) > 0.01) return false
  }
  for (const [id, top] of a.tops) {
    const other = b.tops.get(id)
    if (other == null || Math.abs(other - top) > 0.01) return false
  }
  return true
}

/**
 * Hand out anchor blocks for positions on the page, giving blocks an id the
 * first time they are used. With `textOnly`, only paragraphs and headings
 * count (wherever they are, in lists and quotes too), which is where a
 * wrapped picture has to live.
 */
function anchorer(layout: Layout, editor: Editor) {
  const given = new Map<number, string>()
  let hosts: Block[] | null = null
  return (tr: Transaction, y: number, textOnly = false): { id: string; top: number } | null => {
    const blocks = textOnly ? (hosts ??= measureHosts(editor)) : layout.blocks
    if (!blocks.length) return null
    let index = 0
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i].top <= y) index = i
      else break
    }
    const block = blocks[index]
    let id = block.bid ?? given.get(block.pos)
    if (!id) {
      id = newId()
      given.set(block.pos, id)
      tr.setNodeAttribute(block.pos, 'bid', id)
    }
    return { id, top: block.top }
  }
}

/** The ids of the blocks a wrapped picture can sit inside. */
function hostIds(editor: Editor): Set<string> {
  const ids = new Set<string>()
  eachHost(editor.state.doc, (node) => {
    if (node.attrs.bid) ids.add(node.attrs.bid as string)
  })
  return ids
}

/** A wrapped picture has to sit in a paragraph or heading; this one's became something else (a code block, say). */
function isAdrift(object: Overlay, hosts: Set<string>): boolean {
  return object.t === 'i' && object.l === 'w' && !object.pin && !hosts.has(object.a)
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
}

const StrokeView = memo(function StrokeView({
  stroke,
  top,
  hidden,
  dx,
  dy,
}: {
  stroke: Stroke
  top: number
  hidden: boolean
  dx: number
  dy: number
}) {
  if (hidden) return null
  const pad = strokePad(stroke)
  return (
    <svg
      className={cx('ink-stroke', stroke.m && 'is-marker')}
      style={{
        left: stroke.x - pad,
        top: top - pad,
        transform: dx || dy ? `translate(${dx}px, ${dy}px)` : undefined,
      }}
      width={stroke.w + pad * 2}
      height={stroke.h + pad * 2}
    >
      <path d={strokePath(stroke)} stroke={stroke.c === 'auto' ? 'currentColor' : stroke.c} strokeWidth={stroke.s} />
    </svg>
  )
})

const PictureView = memo(function PictureView({
  picture,
  top,
  selected,
  dx,
  dy,
  onGrab,
}: {
  picture: Picture
  top: number
  selected: boolean
  dx: number
  dy: number
  onGrab: (picture: Picture, event: ReactPointerEvent) => void
}) {
  return (
    <img
      className={cx('ink-picture', selected && 'is-selected', picture.l === 'b' && 'is-behind')}
      src={picture.src}
      alt=""
      draggable={false}
      style={{
        left: picture.x,
        top,
        width: picture.w,
        height: picture.h,
        transform: dx || dy ? `translate(${dx}px, ${dy}px)` : undefined,
      }}
      onPointerDown={(event) => onGrab(picture, event)}
    />
  )
})

/**
 * Everything drawn over the page: pen strokes and free pictures, plus the pen,
 * eraser and lasso that work on them, and the frame and buttons shown around a
 * selected picture.
 */
export function InkLayer({ editor, page, drawing, settings, readOnly, onPen, pages, onMoveRefused, onState, onEditPicture }: InkLayerProps) {
  const [overlay, setOverlayState] = useState<Overlay[]>(() => overlayOf(editor.state))
  const [layout, setLayout] = useState<Layout>(EMPTY_LAYOUT)
  const [selected, setSelected] = useState<ReadonlySet<string>>(NOTHING)
  const [erasing, setErasing] = useState<ReadonlySet<string>>(NOTHING)
  const [shift, setShift] = useState<{ dx: number; dy: number } | null>(null)
  const [ghost, setGhost] = useState<Box | null>(null)
  const [inline, setInline] = useState<InlinePicture | null>(null)
  /** Where wrapped pictures actually are, measured from the text they sit in. */
  const [floats, setFloats] = useState<ReadonlyMap<string, Box>>(NO_FLOATS)
  /** Guide lines (across the page) the thing being dragged is lined up with. */
  const [guides, setGuides] = useState<number[]>(NO_GUIDES)

  const liveRef = useRef<SVGPathElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  /** A finger that went down on a picture behind the text; lifting it without moving selects the picture. */
  const tap = useRef<{ pointer: number; id: string; x: number; y: number } | null>(null)
  const penAt = useRef(0)
  const frame = useRef(0)

  const overlayRef = useLatest(overlay)
  const inlineRef = useLatest(inline)
  const layoutRef = useLatest(layout)
  const floatsRef = useLatest(floats)
  const selectedRef = useLatest(selected)
  const drawingRef = useLatest(drawing)
  const settingsRef = useLatest(settings)
  const readOnlyRef = useLatest(readOnly)
  const onPenRef = useLatest(onPen)
  const pagesRef = useLatest(pages)
  const onMoveRefusedRef = useLatest(onMoveRefused)

  const active = overlay.length > 0 || drawing

  /* ---------- Keeping up with the document ---------- */

  const relayout = useCallback(() => {
    if (editor.isDestroyed) return
    const state = editor.state
    const current = overlayOf(state)
    setOverlayState((previous) => (previous === current ? previous : current))

    // The editor could not place wrapped pictures before the page was on screen.
    placeWrapped(editor.view, anchorTops(editor))
    const next = measure(editor, current.length > 0 || drawingRef.current)
    anchorTops(editor).tops = next.tops
    setLayout((previous) => (sameLayout(previous, next) ? previous : next))

    // Wrapped pictures are laid out by the browser along with the text, so ask where they ended up.
    const origin = editor.view.dom.getBoundingClientRect()
    const found = new Map<string, Box>()
    editor.view.dom.querySelectorAll<HTMLElement>('img.wrap-float').forEach((el) => {
      const r = el.getBoundingClientRect()
      found.set(el.dataset.wrapId ?? '', {
        left: (r.left - origin.left) / next.scale,
        top: (r.top - origin.top) / next.scale,
        right: (r.right - origin.left) / next.scale,
        bottom: (r.bottom - origin.top) / next.scale,
      })
    })
    setFloats((previous) => (sameBoxes(previous, found) ? previous : found))

    const selection = state.selection
    let picture: InlinePicture | null = null
    // Only while the note has the caret: a note that opens on a picture shouldn't show its buttons unasked.
    if (selection instanceof NodeSelection && selection.node.type.name === 'image' && editor.isEditable && editor.isFocused) {
      const el = editor.view.nodeDOM(selection.from)
      if (el instanceof HTMLElement) {
        const dom = editor.view.dom.getBoundingClientRect()
        const r = el.getBoundingClientRect()
        picture = {
          pos: selection.from,
          src: selection.node.attrs.src as string,
          box: {
            left: (r.left - dom.left) / next.scale,
            top: (r.top - dom.top) / next.scale,
            right: (r.right - dom.left) / next.scale,
            bottom: (r.bottom - dom.top) / next.scale,
          },
        }
      }
    }
    setInline((previous) => {
      if (!picture || !previous) return picture
      const same =
        previous.pos === picture.pos &&
        previous.src === picture.src &&
        (['left', 'top', 'right', 'bottom'] as const).every((k) => Math.abs(previous.box[k] - picture.box[k]) < 0.01)
      return same ? previous : picture
    })

    // An anchor block was just removed: now that the page has been laid out
    // again, measure from the block that took over. Likewise a wrapped picture
    // whose paragraph became a list, quote or code block needs a new paragraph.
    const wraps = current.some((o) => o.t === 'i' && o.l === 'w')
    const hosts = wraps ? hostIds(editor) : null
    if (current.some((o) => o.pin || (hosts != null && isAdrift(o, hosts)))) {
      queueMicrotask(() => {
        if (editor.isDestroyed) return
        const latest = overlayOf(editor.state)
        const hosts = hostIds(editor)
        if (!latest.some((o) => o.pin || isAdrift(o, hosts))) return
        const tr = editor.state.tr
        // These go into the note, so they are read with no gaps in the page.
        const fixed = gapFree(editor.view.dom, () => {
          const fresh = measure(editor, true)
          const anchor = anchorer(fresh, editor)
          return latest.map((o) => {
            const wrapped = o.t === 'i' && o.l === 'w'
            if (!o.pin) {
              if (!isAdrift(o, hosts)) return o
              const top = (fresh.tops.get(o.a) ?? 0) + o.y
              const at = anchor(tr, top, true)
              return at ? ({ ...o, a: at.id, y: round1(Math.max(0, top - at.top)) } as Overlay) : o
            }
            const { pin: _pin, ...rest } = o
            // While pinned, `y` is measured from the top of the page.
            const at = wrapped ? anchor(tr, o.y, true) : null
            if (at) return { ...rest, a: at.id, y: round1(Math.max(0, o.y - at.top)) } as Overlay
            return { ...rest, y: round1(o.y - (fresh.tops.get(o.a) ?? 0)) } as Overlay
          })
        })
        if (fixed.every((o, i) => o === latest[i])) return
        editor.view.dispatch(setOverlay(tr, fixed).setMeta('addToHistory', false))
      })
    }
  }, [editor, drawingRef])

  useEffect(() => {
    relayout()
    editor.on('transaction', relayout)
    editor.on('focus', relayout)
    editor.on('blur', relayout)
    const observer = new ResizeObserver(relayout)
    observer.observe(editor.view.dom)
    document.fonts?.ready.then(relayout).catch(() => {})
    // Printing pages view moves everything just before the browser lays the page out, with no frame between.
    const relayoutNow = () => flushSync(relayout)
    editor.view.dom.addEventListener('pages-layout', relayoutNow)
    return () => {
      editor.view.dom.removeEventListener('pages-layout', relayoutNow)
      editor.off('transaction', relayout)
      editor.off('focus', relayout)
      editor.off('blur', relayout)
      observer.disconnect()
    }
  }, [editor, relayout])

  useEffect(relayout, [drawing, relayout])

  const topOf = useCallback(
    (object: Overlay, using: Layout = layout) => (object.pin ? 0 : (using.tops.get(object.a) ?? 0)) + object.y,
    [layout],
  )

  const bottom = useMemo(() => {
    let max = 0
    for (const object of overlay) max = Math.max(max, topOf(object) + object.h)
    return Math.ceil(max)
  }, [overlay, topOf])

  useEffect(() => {
    onState({ has: overlay.length > 0, bottom })
  }, [overlay.length > 0, bottom, onState]) // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- Changing things ---------- */

  const boxOf = useCallback(
    (object: Overlay, using: Layout = layoutRef.current): Box => {
      const float = object.t === 'i' && object.l === 'w' ? floatsRef.current.get(object.id) : undefined
      if (float) return float
      const top = (object.pin ? 0 : (using.tops.get(object.a) ?? 0)) + object.y
      const pad = object.t === 's' ? strokePad(object) : 0
      return { left: object.x - pad, top: top - pad, right: object.x + object.w + pad, bottom: top + object.h + pad }
    },
    [layoutRef, floatsRef],
  )

  const commit = useCallback(
    (build: (tr: Transaction, current: Overlay[], fresh: Layout) => Overlay[] | null) => {
      const tr = editor.state.tr
      // Whatever this builds goes into the note, so it is read with no gaps in the page.
      const next = gapFree(editor.view.dom, () => build(tr, overlayOf(editor.state), measure(editor, true)))
      if (!next) return
      editor.view.dispatch(closeHistory(setOverlay(tr, next)))
    },
    [editor],
  )

  const remove = useCallback(
    (ids: ReadonlySet<string>) => {
      if (!ids.size) return
      commit((_tr, current) => current.filter((o) => !ids.has(o.id)))
      setSelected(NOTHING)
    },
    [commit],
  )

  const moveSelected = useCallback(
    (dx: number, dy: number) => {
      const ids = selectedRef.current
      if (!ids.size || (!dx && !dy)) return
      if (pagesRef.current) return onMoveRefusedRef.current()
      commit((tr, current, fresh) => {
        const anchor = anchorer(fresh, editor)
        return current.map((object) => {
          if (!ids.has(object.id)) return object
          const top = (object.pin ? 0 : (fresh.tops.get(object.a) ?? 0)) + object.y + dy
          const at = anchor(tr, top, object.t === 'i' && object.l === 'w')
          if (!at) return object
          const { pin: _pin, ...rest } = object
          return { ...rest, a: at.id, x: round1(object.x + dx), y: round1(top - at.top) } as Overlay
        })
      })
    },
    [commit, selectedRef, pagesRef, onMoveRefusedRef],
  )

  const selectionBox = useMemo(() => {
    if (!selected.size) return null
    return unionBox(overlay.filter((o) => selected.has(o.id)).map((o) => boxOf(o, layout)))
    // `floats` is read inside boxOf: a wrapped picture's box follows the text.
  }, [selected, overlay, layout, boxOf, floats]) // eslint-disable-line react-hooks/exhaustive-deps
  const selectionBoxRef = useLatest(selectionBox)

  const onlyPicture = useMemo(() => {
    if (selected.size !== 1) return null
    const object = overlay.find((o) => selected.has(o.id))
    return object?.t === 'i' ? object : null
  }, [selected, overlay])

  // Drop a selection whose objects no longer exist (undo, sync, another edit).
  useEffect(() => {
    if (!selected.size) return
    const alive = new Set(overlay.map((o) => o.id))
    if ([...selected].some((id) => !alive.has(id))) {
      setSelected(new Set([...selected].filter((id) => alive.has(id))))
    }
  }, [overlay, selected])

  // Handwriting is only selectable with the lasso. Outside drawing, a single free picture can be.
  useEffect(() => {
    if (drawing && settings.tool === 'select') return
    setSelected((current) => (!drawing && onlyPictureIn(current, overlayRef.current) ? current : NOTHING))
  }, [drawing, settings.tool, overlayRef])

  /* ---------- Pointer input ---------- */

  const pointOf = useCallback(
    (event: { clientX: number; clientY: number }): [number, number] => {
      const dom = editor.view.dom as HTMLElement
      const rect = dom.getBoundingClientRect()
      const scale = rect.width / dom.offsetWidth || 1
      return [(event.clientX - rect.left) / scale, (event.clientY - rect.top) / scale]
    },
    [editor],
  )

  const drawLive = useCallback((points: number[], close = false, straight = false) => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      const d = straight ? pathAlong(points) : pathThrough(points) + (close && points.length > 4 ? 'Z' : '')
      liveRef.current?.setAttribute('d', d)
    })
  }, [])

  const styleLive = useCallback((style: StrokeStyle | 'lasso') => {
    const path = liveRef.current
    if (!path) return
    path.setAttribute('d', '')
    if (style === 'lasso') {
      path.setAttribute('class', 'is-lasso')
      path.removeAttribute('style')
    } else {
      path.setAttribute('class', style.marker ? 'is-marker' : '')
      path.setAttribute(
        'style',
        `stroke:${style.color === 'auto' ? 'currentColor' : style.color};stroke-width:${style.size}px`,
      )
    }
  }, [])

  const hitAt = useCallback(
    (x: number, y: number, reach: number): Overlay | null => {
      // Handwriting is drawn above pictures, so it is found first.
      const all = overlayRef.current
      let picture: Overlay | null = null
      for (let i = all.length - 1; i >= 0; i--) {
        const object = all[i]
        const box = boxOf(object)
        if (x < box.left - reach || x > box.right + reach || y < box.top - reach || y > box.bottom + reach) continue
        if (object.t === 'i') {
          picture ??= object
          continue
        }
        const pad = strokePad(object)
        if (distanceToStroke(object, x - box.left - pad, y - box.top - pad) <= object.s / 2 + reach) return object
      }
      return picture
    },
    [overlayRef, boxOf],
  )

  const eraseAt = useCallback(
    (g: Extract<Gesture, { kind: 'erase' }>, x: number, y: number) => {
      const all = overlayRef.current
      let changed = false
      for (const object of all) {
        if (object.t !== 's' || g.gone.has(object.id)) continue
        const box = boxOf(object)
        if (x < box.left - 6 || x > box.right + 6 || y < box.top - 6 || y > box.bottom + 6) continue
        const pad = strokePad(object)
        if (distanceToStroke(object, x - box.left - pad, y - box.top - pad) <= object.s / 2 + 5) {
          g.gone.add(object.id)
          changed = true
        }
      }
      if (changed) setErasing(new Set(g.gone))
    },
    [overlayRef, boxOf],
  )

  const capture = useCallback(
    (pointer: number) => {
      try {
        page?.setPointerCapture(pointer)
      } catch {
        // The pointer may already be gone; the gesture still ends on pointerup.
      }
    },
    [page],
  )

  /** Give every paragraph an id, so a wrapped picture can be handed to any of them while it is dragged. */
  const nameParagraphs = useCallback(() => {
    const tr = editor.state.tr
    eachHost(editor.state.doc, (node, pos) => {
      if (!node.attrs.bid) tr.setNodeAttribute(pos, 'bid', newId())
    })
    if (tr.steps.length) editor.view.dispatch(tr.setMeta('addToHistory', false))
  }, [editor])

  /** Select a picture and start dragging it. */
  const grabPicture = useCallback(
    (picture: Picture, event: PointerEvent | ReactPointerEvent, through = false) => {
      if (drawingRef.current || readOnlyRef.current || event.pointerType === 'pen' || gesture.current) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      ;(editor.view.dom as HTMLElement).blur()
      window.getSelection()?.removeAllRanges()
      setSelected(new Set([picture.id]))
      capture(event.pointerId)
      const wrapped = picture.l === 'w' && floatsRef.current.has(picture.id)
      if (wrapped) nameParagraphs()
      const [x, y] = pointOf(event)
      gesture.current = {
        kind: 'move',
        pointer: event.pointerId,
        x,
        y,
        dx: 0,
        dy: 0,
        start: boxOf(picture),
        wrap: wrapped ? picture : null,
        through,
        cx: event.clientX,
        cy: event.clientY,
        dragging: false,
      }
      // A wrapped picture is moved by the editor, not by this layer; this hides its buttons meanwhile.
      if (wrapped) setShift(STILL)
    },
    [editor, capture, pointOf, boxOf, nameParagraphs, drawingRef, readOnlyRef, floatsRef],
  )
  const grabRef = useLatest(grabPicture)

  // Wrapped pictures are drawn inside the text by the editor; this is how pressing one reaches us.
  useEffect(() => {
    const shared = anchorTops(editor)
    shared.grab = (id, event) => {
      const picture = overlayRef.current.find((o) => o.id === id)
      if (picture?.t === 'i') grabRef.current(picture, event)
    }
    return () => {
      shared.grab = null
      shared.preview = null
    }
  }, [editor, overlayRef, grabRef])

  useEffect(() => {
    if (!page) return

    /** The topmost picture behind the text at this point, if any. */
    const behindAt = (event: PointerEvent): Picture | null => {
      const [x, y] = pointOf(event)
      const all = overlayRef.current
      for (let i = all.length - 1; i >= 0; i--) {
        const object = all[i]
        if (object.t !== 'i' || object.l !== 'b') continue
        const box = boxOf(object)
        if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return object
      }
      return null
    }

    /** Whether a point on the page lies on a picture that sits in the text. */
    const onPicture = (x: number, y: number): boolean => {
      const dom = editor.view.dom as HTMLElement
      const origin = dom.getBoundingClientRect()
      const scale = origin.width / dom.offsetWidth || 1
      const cx = origin.left + x * scale
      const cy = origin.top + y * scale
      for (const img of dom.querySelectorAll('img')) {
        const r = img.getBoundingClientRect()
        if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) return true
      }
      return false
    }

    const down = (event: PointerEvent) => {
      if (readOnlyRef.current || gesture.current) return
      if ((event.target as Element).closest?.('[data-ink-ui]')) return
      const isPen = event.pointerType === 'pen'
      let current = settingsRef.current

      if (isPen) {
        penAt.current = event.timeStamp
        // A pen always writes. Turn drawing on if it was off, and let fingers scroll from now on.
        const wasDrawing = drawingRef.current
        // Drawing can change the layout, so that has to be done before the first point is placed.
        if (!wasDrawing) flushSync(() => onPenRef.current(event.clientY))
        else if (current.finger) onPenRef.current(event.clientY)
        if (!wasDrawing) current = { ...current, tool: current.tool === 'select' ? 'pen' : current.tool }
      } else {
        if (!drawingRef.current) {
          const target = event.target as Element
          // Pictures in front of the text, and ones the text flows around, answer for themselves.
          if (target.closest?.('.ink-picture, .wrap-float')) return
          const chosen = selectedRef.current
          const under = target.closest?.(OWN_CLICKS) ? null : behindAt(event)
          if (!under) {
            if (chosen.size) setSelected(NOTHING)
            return
          }
          // A picture behind the text is picked up wherever no lettering covers it,
          // and anywhere at all once it is selected.
          const lettering = overText(event.clientX, event.clientY)
          if (chosen.has(under.id)) {
            grabRef.current(under, event, lettering)
          } else if (lettering) {
            if (chosen.size) setSelected(NOTHING)
          } else if (event.pointerType === 'touch') {
            // A finger scrolls the page, so it taps a picture to select it before it can drag it.
            tap.current = { pointer: event.pointerId, id: under.id, x: event.clientX, y: event.clientY }
            if (chosen.size) setSelected(NOTHING)
          } else {
            grabRef.current(under, event)
          }
          return
        }
        if (event.pointerType === 'touch' && !current.finger) return
        if (event.pointerType === 'mouse' && event.button !== 0) return
      }

      event.preventDefault()
      event.stopPropagation()
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      capture(event.pointerId)
      const [x, y] = pointOf(event)
      // The button on the side or end of some pens means "erase".
      const tool = isPen && (event.buttons & 32) !== 0 ? 'eraser' : current.tool

      if (tool === 'eraser') {
        const g: Gesture = { kind: 'erase', pointer: event.pointerId, gone: new Set(), x, y }
        gesture.current = g
        eraseAt(g, x, y)
      } else if (tool === 'select') {
        const box = selectionBoxRef.current
        if (box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
          const ids = selectedRef.current
          const only = ids.size === 1 ? overlayRef.current.find((o) => ids.has(o.id)) : undefined
          const wrap = only?.t === 'i' && only.l === 'w' && floatsRef.current.has(only.id) ? only : null
          if (wrap) {
            nameParagraphs()
            setShift(STILL)
          }
          gesture.current = {
            kind: 'move',
            pointer: event.pointerId,
            x,
            y,
            dx: 0,
            dy: 0,
            // Handwriting moves freely; only a picture lines itself up with the page.
            start: only?.t === 'i' ? box : null,
            wrap,
            through: false,
            cx: event.clientX,
            cy: event.clientY,
            dragging: false,
          }
        } else {
          setSelected(NOTHING)
          styleLive('lasso')
          gesture.current = { kind: 'lasso', pointer: event.pointerId, points: [x, y] }
        }
      } else {
        const style = styleFor({ ...current, tool })
        styleLive(style)
        gesture.current = {
          kind: 'stroke',
          pointer: event.pointerId,
          points: [x, y],
          style,
          hold: 0,
          rest: [event.clientX, event.clientY],
          shape: null,
        }
        drawLive([x, y])
      }
    }

    const move = (event: PointerEvent) => {
      const g = gesture.current
      if (!g || event.pointerId !== g.pointer) return
      event.preventDefault()
      const events = event.getCoalescedEvents?.() ?? []
      if (g.kind === 'stroke' && g.shape) {
        // Already tidied. A straight line can still be swung about by its far end.
        if (g.shape.line) {
          const [x, y] = pointOf(event)
          g.shape.points = straighten(g.shape.points[0], g.shape.points[1], x, y)
          drawLive(g.shape.points, false, true)
        }
      } else if (g.kind === 'stroke' || g.kind === 'lasso') {
        for (const each of events.length ? events : [event]) {
          const [x, y] = pointOf(each)
          const n = g.points.length
          if (Math.hypot(x - g.points[n - 2], y - g.points[n - 1]) >= 0.5) g.points.push(x, y)
        }
        drawLive(g.points, g.kind === 'lasso')
        // Holding the pen still at the end of a line tidies it into a clean shape.
        if (g.kind === 'stroke' && settingsRef.current.shapes !== false) {
          if (Math.hypot(event.clientX - g.rest[0], event.clientY - g.rest[1]) > HOLD_SLOP) {
            g.rest = [event.clientX, event.clientY]
            window.clearTimeout(g.hold)
            g.hold = window.setTimeout(() => {
              if (gesture.current !== g || g.shape) return
              const shape = recognise(g.points)
              if (!shape) return
              g.shape = shape
              drawLive(shape.points, false, shape.straight)
              navigator.vibrate?.(8)
            }, HOLD_MS)
          }
        }
      } else if (g.kind === 'erase') {
        for (const each of events.length ? events : [event]) {
          // A quick flick can jump right over a thin line, so check along the way too.
          const [x, y] = pointOf(each)
          const steps = Math.max(1, Math.ceil(Math.hypot(x - g.x, y - g.y) / 3))
          for (let i = 1; i <= steps; i++) eraseAt(g, g.x + ((x - g.x) * i) / steps, g.y + ((y - g.y) * i) / steps)
          g.x = x
          g.y = y
        }
      } else if (g.kind === 'move') {
        // A click that wobbles a little should select, not nudge.
        if (!g.dragging && Math.hypot(event.clientX - g.cx, event.clientY - g.cy) < SLOP) return
        if (pagesRef.current) {
          // Where it was dropped could only be read from a page with gaps in it.
          gesture.current = null
          setShift(null)
          onMoveRefusedRef.current()
          return
        }
        g.dragging = true
        const [x, y] = pointOf(event)
        let dx = x - g.x
        const dy = y - g.y
        // Line up with the middle of the page or either margin when close. Alt turns this off.
        let lines = NO_GUIDES
        if (g.start && !event.altKey) {
          const width = layoutRef.current.width
          let best: { by: number; guide: number } | null = null
          for (const [guide, edge] of [
            [width / 2, (g.start.left + g.start.right) / 2],
            [0, g.start.left],
            [width, g.start.right],
          ]) {
            const by = guide - (edge + dx)
            if (Math.abs(by) <= SNAP && (!best || Math.abs(by) < Math.abs(best.by))) best = { by, guide }
          }
          if (best) {
            dx += best.by
            lines = [best.guide]
          }
        }
        g.dx = dx
        g.dy = dy
        setGuides((previous) => (previous.length === lines.length && previous[0] === lines[0] ? previous : lines))

        if (g.wrap && g.start) {
          // Hand the picture to the paragraph it is now beside; the text flows around it as it goes.
          const left = g.start.left + dx
          const top = g.start.top + dy
          const shared = anchorTops(editor)
          for (let pass = 0; pass < 3; pass++) {
            const paragraphs = measureHosts(editor).filter((b) => b.bid)
            let home = paragraphs[0]
            for (const block of paragraphs) {
              if (block.top <= top) home = block
              else break
            }
            if (!home?.bid) break
            const was = shared.preview ?? g.wrap
            const next = { id: g.wrap.id, a: home.bid, x: round1(left), y: round1(Math.max(0, top - home.top)) }
            if (was.a === next.a && was.x === next.x && was.y === next.y) break
            shared.preview = next
            // Nothing in the note changes yet; this only asks the editor to draw the picture again.
            editor.view.dispatch(editor.state.tr.setMeta('wrapPreview', true))
            // Leaving a paragraph lets its text close up, which moves the ones below: look once more.
            if (was.a === next.a) break
          }
        } else {
          setShift({ dx, dy })
        }
      } else {
        const [x, y] = pointOf(event)
        const { start, corner } = g
        const width = start.right - start.left
        const height = start.bottom - start.top
        const sx = corner === 'ne' || corner === 'se' ? 1 : -1
        const sy = corner === 'sw' || corner === 'se' ? 1 : -1
        let factor = Math.max((width + sx * (x - g.x)) / width, g.inline ? 0 : (height + sy * (y - g.y)) / height)
        const limit = g.inline ? layoutRef.current.width / width : 3000 / width
        factor = Math.max(24 / width, Math.min(factor, limit))
        const w = width * factor
        const h = height * factor
        g.box = {
          left: sx > 0 ? start.left : start.right - w,
          right: sx > 0 ? start.left + w : start.right,
          top: sy > 0 ? start.top : start.bottom - h,
          bottom: sy > 0 ? start.top + h : start.bottom,
        }
        setGhost(g.box)
      }
    }

    const up = (event: PointerEvent) => {
      const tapped = tap.current
      if (tapped && tapped.pointer === event.pointerId) {
        tap.current = null
        const still = Math.hypot(event.clientX - tapped.x, event.clientY - tapped.y) < 10
        if (event.type === 'pointerup' && still && overlayRef.current.some((o) => o.id === tapped.id)) {
          ;(editor.view.dom as HTMLElement).blur()
          window.getSelection()?.removeAllRanges()
          setSelected(new Set([tapped.id]))
          // The tap would go on to put the cursor in the text and bring the keyboard up.
          const swallow = (late: Event) => {
            late.preventDefault()
            late.stopPropagation()
          }
          page.addEventListener('mousedown', swallow, { capture: true, once: true })
          window.setTimeout(() => page.removeEventListener('mousedown', swallow, true), 400)
        }
      }

      const g = gesture.current
      if (!g || event.pointerId !== g.pointer) return
      gesture.current = null
      cancelAnimationFrame(frame.current)
      liveRef.current?.setAttribute('d', '')
      const cancelled = event.type === 'pointercancel'

      if (g.kind === 'stroke') {
        window.clearTimeout(g.hold)
        if (cancelled) return
        commit((tr, current, fresh) => {
          // "Black" follows the page: white on a dark page. On a picture (a slide, a scan) that
          // would vanish, so there it is always dark.
          const style = g.style.color === 'auto' && onPicture(g.points[0], g.points[1]) ? { ...g.style, color: PICTURE_INK } : g.style
          const stroke = g.shape
            ? buildStroke(newId(), g.shape.points, style, g.shape.straight)
            : buildStroke(newId(), g.points, style)
          const at = anchorer(fresh, editor)(tr, stroke.y)
          if (!at) return null
          stroke.a = at.id
          stroke.y = round1(stroke.y - at.top)
          return [...current, stroke]
        })
      } else if (g.kind === 'erase') {
        setErasing(NOTHING)
        if (!cancelled && g.gone.size) commit((_tr, current) => current.filter((o) => !g.gone.has(o.id)))
      } else if (g.kind === 'lasso') {
        if (cancelled) return
        const [x, y] = [g.points[0], g.points[1]]
        let minX = Infinity
        let maxX = -Infinity
        let minY = Infinity
        let maxY = -Infinity
        for (let i = 0; i < g.points.length; i += 2) {
          minX = Math.min(minX, g.points[i])
          maxX = Math.max(maxX, g.points[i])
          minY = Math.min(minY, g.points[i + 1])
          maxY = Math.max(maxY, g.points[i + 1])
        }
        if (maxX - minX < 6 && maxY - minY < 6) {
          // A tap rather than a loop: pick whatever is under it.
          const hit = hitAt(x, y, 6)
          setSelected(hit ? new Set([hit.id]) : NOTHING)
        } else {
          const picked = new Set<string>()
          for (const object of overlayRef.current) {
            const box = boxOf(object)
            if (box.right < minX || box.left > maxX || box.bottom < minY || box.top > maxY) continue
            const pad = object.t === 's' ? strokePad(object) : 0
            if (enclosedShare(object, box.left + pad, box.top + pad, g.points) >= 0.6) picked.add(object.id)
          }
          setSelected(picked)
        }
      } else if (g.kind === 'move') {
        setShift(null)
        setGuides(NO_GUIDES)
        const shared = anchorTops(editor)
        const landed = shared.preview
        shared.preview = null
        const moved = g.dragging ? Math.hypot(g.dx, g.dy) : 0
        if (g.through && !cancelled && !g.dragging) {
          // A click on the words rather than a drag: let go of the picture and put the cursor there.
          setSelected(NOTHING)
          const at = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (at) {
            editor.commands.setTextSelection(at.pos)
            editor.view.focus()
          }
        } else if (g.wrap) {
          if (landed && !cancelled && moved > 1) {
            commit((_tr, current) =>
              current.map((object) => {
                if (object.id !== landed.id || object.t !== 'i') return object
                const { pin: _pin, ...rest } = object
                return { ...rest, a: landed.a, x: landed.x, y: landed.y }
              }),
            )
          } else if (landed) {
            // Dropped the drag: put the picture back where it was.
            editor.view.dispatch(editor.state.tr.setMeta('wrapPreview', true))
          }
        } else if (!cancelled && moved > 1) {
          moveSelected(g.dx, g.dy)
        }
      } else {
        setGhost(null)
        if (cancelled) return
        const { box } = g
        if (g.inline) {
          const target = inlineRef.current
          const node = target && editor.state.doc.nodeAt(target.pos)
          if (target && node?.type.name === 'image') {
            const share = Math.max(5, Math.min(100, ((box.right - box.left) / layoutRef.current.width) * 100))
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(target.pos, null, { ...node.attrs, width: `${Math.round(share * 10) / 10}%` }),
            )
          }
        } else {
          const id = [...selectedRef.current][0]
          commit((tr, current, fresh) => {
            const anchor = anchorer(fresh, editor)
            return current.map((object) => {
              if (object.id !== id || object.t !== 'i') return object
              const at = anchor(tr, box.top, object.l === 'w')
              if (!at) return object
              const { pin: _pin, ...rest } = object
              return {
                ...rest,
                a: at.id,
                x: round1(box.left),
                y: round1(object.l === 'w' ? Math.max(0, box.top - at.top) : box.top - at.top),
                w: round1(box.right - box.left),
                h: round1(box.bottom - box.top),
              }
            })
          })
        }
      }
    }

    // Stop the page scrolling under a pen. Fingers are left alone unless they draw.
    const touch = (event: TouchEvent) => {
      if (readOnlyRef.current) return
      if ((event.target as Element).closest?.('[data-ink-ui]')) return
      const first = event.changedTouches[0] as (Touch & { touchType?: string }) | undefined
      const pen = first?.touchType === 'stylus' || event.timeStamp - penAt.current < 80
      if (pen || gesture.current) event.preventDefault()
    }

    page.addEventListener('pointerdown', down, true)
    page.addEventListener('pointermove', move)
    page.addEventListener('pointerup', up)
    page.addEventListener('pointercancel', up)
    page.addEventListener('touchstart', touch, { passive: false })
    return () => {
      page.removeEventListener('pointerdown', down, true)
      page.removeEventListener('pointermove', move)
      page.removeEventListener('pointerup', up)
      page.removeEventListener('pointercancel', up)
      page.removeEventListener('touchstart', touch)
    }
    // Everything else these handlers read comes through refs.
  }, [page, editor]) // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- Pictures ---------- */

  const startResize = (corner: Corner, isInline: boolean, start: Box) => (event: ReactPointerEvent) => {
    if (gesture.current) return
    if (pages && !isInline) return onMoveRefused()
    event.preventDefault()
    event.stopPropagation()
    capture(event.pointerId)
    const [x, y] = pointOf(event)
    gesture.current = { kind: 'resize', pointer: event.pointerId, corner, x, y, start, inline: isInline, box: start }
  }

  const editFree = (picture: Picture) => {
    onEditPicture({
      src: picture.src,
      apply: (src, size) => {
        commit((_tr, current) =>
          current.map((o) =>
            o.id === picture.id && o.t === 'i' ? { ...o, src, h: round1((o.w * size.h) / size.w) } : o,
          ),
        )
      },
    })
  }

  const editInline = (target: InlinePicture) => {
    onEditPicture({
      src: target.src,
      apply: (src) => {
        const current = inlineRef.current
        const pos = current?.src === target.src ? current.pos : target.pos
        const node = editor.state.doc.nodeAt(pos)
        if (node?.type.name !== 'image') return
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, null, { ...node.attrs, src }))
      },
    })
  }

  /** Move a picture that sits in the text to the left, middle or right of the page. */
  const alignInline = (target: InlinePicture, side: 'left' | 'center' | 'right') => {
    const node = editor.state.doc.nodeAt(target.pos)
    if (node?.type.name !== 'image') return
    const attrs = { ...node.attrs, align: side === 'left' ? null : side }
    editor.view.dispatch(editor.state.tr.setNodeMarkup(target.pos, null, attrs))
  }

  /** Put a free picture in front of the text, behind it, or have the text flow around it. */
  const setLayer = (picture: Picture, layer: PictureLayer) => {
    if (layerOf(picture) === layer) return
    if (pages) return onMoveRefused()
    if (layer === 'wrap') nameParagraphs()
    commit((tr, current, fresh) => {
      const anchor = anchorer(fresh, editor)
      return current.map((object) => {
        if (object.id !== picture.id || object.t !== 'i') return object
        const { l: _layer, pin: _pin, ...rest } = object
        const box = boxOf(object, fresh)
        if (layer !== 'wrap') {
          // Keep it exactly where it is on the page (a wrapped picture may have been nudged by the text).
          const at = anchor(tr, box.top)
          const placed = at ? { ...rest, a: at.id, x: round1(box.left), y: round1(box.top - at.top) } : rest
          return layer === 'behind' ? { ...placed, l: 'b' as const } : placed
        }
        const at = anchor(tr, box.top, true)
        // With no paragraph to sit in there is nothing for text to flow around.
        if (!at) return object
        return { ...rest, a: at.id, x: round1(box.left), y: round1(Math.max(0, box.top - at.top)), l: 'w' as const }
      })
    })
  }

  /** Lift a picture out of the text so it can be put anywhere. */
  const freeInline = (target: InlinePicture) => {
    if (pages) return onMoveRefused()
    const state = editor.state
    const node = state.doc.nodeAt(target.pos)
    if (node?.type.name !== 'image') return
    const fresh = measure(editor, true)
    const tr = state.tr
    const others = fresh.blocks.filter((b) => b.pos !== target.pos)
    let anchorId: string
    if (others.length) {
      const above = others.filter((b) => b.top <= target.box.top)
      const block = above[above.length - 1] ?? others[0]
      anchorId = block.bid ?? newId()
      if (!block.bid) tr.setNodeAttribute(block.pos, 'bid', anchorId)
      tr.delete(target.pos, target.pos + node.nodeSize)
    } else {
      // The picture was the only thing in the note: leave an empty line in its place.
      anchorId = newId()
      tr.replaceWith(target.pos, target.pos + node.nodeSize, state.schema.nodes.paragraph.create({ bid: anchorId }))
    }
    const picture: Picture = {
      id: newId(),
      t: 'i',
      a: anchorId,
      x: round1(target.box.left),
      // Measured from the top of the page until the text has settled into the gap.
      y: round1(target.box.top),
      pin: 1,
      w: round1(target.box.right - target.box.left),
      h: round1(target.box.bottom - target.box.top),
      src: target.src,
    }
    editor.view.dispatch(closeHistory(setOverlay(tr, [...overlayOf(state), picture])))
    ;(editor.view.dom as HTMLElement).blur()
    setSelected(new Set([picture.id]))
  }

  /** Put a free picture back into the text, after the block it is nearest to. */
  const settlePicture = (picture: Picture) => {
    const state = editor.state
    const fresh = gapFree(editor.view.dom, () => measure(editor, true))
    const top = (picture.pin ? 0 : (fresh.tops.get(picture.a) ?? 0)) + picture.y
    let at = 0
    for (const block of fresh.blocks) {
      if (block.top > top) break
      at = block.pos + (state.doc.nodeAt(block.pos)?.nodeSize ?? 0)
    }
    const share = Math.max(5, Math.min(100, (picture.w / (fresh.width || picture.w)) * 100))
    const node = state.schema.nodes.image.create({ src: picture.src, width: `${Math.round(share)}%` })
    const tr = state.tr.insert(at, node)
    setOverlay(tr, overlayOf(state).filter((o) => o.id !== picture.id))
    editor.view.dispatch(closeHistory(tr))
    setSelected(NOTHING)
  }

  /* ---------- Keyboard and clicking away ---------- */

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key.toLowerCase() === 'z' && (drawingRef.current || selectedRef.current.size)) {
        event.preventDefault()
        if (event.shiftKey) editor.commands.redo()
        else editor.commands.undo()
        return
      }
      if (!selectedRef.current.size) return
      const step = event.shiftKey ? 10 : 1
      const nudge = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
      if (nudge && !mod && !event.altKey && !gesture.current) {
        event.preventDefault()
        moveSelected(nudge[0], nudge[1])
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        remove(selectedRef.current)
      } else if (event.key === 'Escape') {
        // Handled here: the note's own Escape (leave drawing) should wait for the next press.
        event.preventDefault()
        setSelected(NOTHING)
      }
    }
    const away = (event: PointerEvent) => {
      if (drawingRef.current || !selectedRef.current.size) return
      const target = event.target as Element
      if (target.closest?.('[data-ink-ui], .ink-picture, .wrap-float')) return
      // A press on the page may be meant for a picture behind the text, so the page's own handler decides.
      if (page?.contains(target) && !readOnlyRef.current) return
      setSelected(NOTHING)
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', away, true)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', away, true)
    }
  }, [editor, page, remove, moveSelected, drawingRef, selectedRef, readOnlyRef])

  /* ---------- Rendering ---------- */

  const dx = shift?.dx ?? 0
  const dy = shift?.dy ?? 0
  const frameBox = ghost ?? (selectionBox && shiftBox(selectionBox, dx, dy)) ?? (!drawing ? inline?.box : null) ?? null
  const framedInline = !selectionBox && !drawing && inline ? inline : null
  const showHandles = !readOnly && !shift && (onlyPicture != null || framedInline != null)
  const handleBox = ghost ?? (onlyPicture ? selectionBox : framedInline?.box) ?? null
  const corners: Corner[] = framedInline ? ['ne', 'se'] : ['nw', 'ne', 'sw', 'se']
  const showBar = !readOnly && !shift && !ghost && frameBox != null && (selectionBox != null || framedInline != null)
  const scale = layout.scale || 1

  // The buttons go above the picture, or below it when there is no room, or the top of it is out of sight.
  let barTop = 0
  let barAbove = true
  if (showBar && frameBox) {
    const dom = editor.view.dom.getBoundingClientRect()
    const view = page?.closest('.canvas')?.getBoundingClientRect()
    const seenTop = (Math.max(view?.top ?? 0, 0) - dom.top) / scale
    const seenBottom = (Math.min(view?.bottom ?? window.innerHeight, window.innerHeight) - dom.top) / scale
    const room = 46 / scale
    const gap = 8 / scale
    if (frameBox.top - room >= Math.max(0, seenTop)) {
      barTop = frameBox.top - gap
    } else {
      barAbove = false
      barTop = frameBox.bottom + room <= seenBottom ? frameBox.bottom + gap : Math.max(frameBox.top, seenTop) + gap
    }
  }

  // Keep the buttons on screen when the picture is near the edge of it.
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return
    bar.style.setProperty('--nudge', '0px')
    const view = page?.closest('.canvas')?.getBoundingClientRect()
    const left = Math.max(view?.left ?? 0, 0) + 6
    const right = Math.min(view?.right ?? window.innerWidth, window.innerWidth) - 6
    const rect = bar.getBoundingClientRect()
    let by = 0
    if (rect.right > right) by = right - rect.right
    if (rect.left + by < left) by = left - rect.left
    if (by) bar.style.setProperty('--nudge', `${by / scale}px`)
  })

  // Guide lines run the whole height of the page, so they are drawn on the page itself.
  let columnLeft = 0
  if (guides.length && page) {
    columnLeft = (editor.view.dom.getBoundingClientRect().left - page.getBoundingClientRect().left) / scale
    columnLeft -= page.clientLeft
  }

  if (!active && !inline) return <div className="ink-objects" aria-hidden="true" />

  const layer = onlyPicture ? layerOf(onlyPicture) : null
  const inlineAlign = framedInline ? (editor.state.doc.nodeAt(framedInline.pos)?.attrs.align as string | null) : null
  const inlineSide = inlineAlign === 'center' || inlineAlign === 'right' ? inlineAlign : 'left'
  // Text can only flow around a picture where there is a paragraph or heading for it to sit in.
  let canWrap = false
  if (onlyPicture) eachHost(editor.state.doc, () => void (canWrap = true))

  return (
    <>
      {/* Pictures placed behind the text. They are pressed through the text, so they take no clicks themselves. */}
      <div className="ink-under" aria-hidden="true">
        {overlay.map((object) => {
          if (object.t !== 'i' || object.l !== 'b') return null
          const moving = shift != null && selected.has(object.id)
          return (
            <PictureView
              key={object.id}
              picture={object}
              top={topOf(object)}
              selected={selected.has(object.id)}
              dx={moving ? dx : 0}
              dy={moving ? dy : 0}
              onGrab={grabPicture}
            />
          )
        })}
      </div>

      <div className="ink-objects">
        {/* Pictures first, so that handwriting always shows on top of them. */}
        {overlay.map((object) => {
          if (object.t !== 'i' || object.l === 'b') return null
          // A wrapped picture is drawn by the editor, inside the paragraph it sits in.
          if (object.l === 'w' && floats.has(object.id)) return null
          const moving = shift != null && selected.has(object.id)
          return (
            <PictureView
              key={object.id}
              picture={object}
              top={topOf(object)}
              selected={selected.has(object.id)}
              dx={moving ? dx : 0}
              dy={moving ? dy : 0}
              onGrab={grabPicture}
            />
          )
        })}
        {overlay.map((object) => {
          if (object.t !== 's') return null
          const moving = shift != null && selected.has(object.id)
          return (
            <StrokeView
              key={object.id}
              stroke={object}
              top={topOf(object)}
              hidden={erasing.has(object.id)}
              dx={moving ? dx : 0}
              dy={moving ? dy : 0}
            />
          )
        })}

        <svg className="ink-live" width="1" height="1" aria-hidden="true">
          <path ref={liveRef} />
        </svg>

        {frameBox && (
          <div
            className={cx('ink-frame', ghost && 'is-ghost')}
            style={{
              left: frameBox.left,
              top: frameBox.top,
              width: frameBox.right - frameBox.left,
              height: frameBox.bottom - frameBox.top,
            }}
          />
        )}

        {showHandles &&
          handleBox &&
          corners.map((corner) => (
            <div
              key={corner}
              data-ink-ui
              className={`ink-handle is-${corner}`}
              style={{
                left: corner === 'nw' || corner === 'sw' ? handleBox.left : handleBox.right,
                top: corner === 'nw' || corner === 'ne' ? handleBox.top : handleBox.bottom,
              }}
              onPointerDown={startResize(corner, framedInline != null, handleBox)}
            />
          ))}

        {showBar && frameBox && (
          <div
            ref={barRef}
            data-ink-ui
            className={cx('pic-bar', barAbove && 'is-above')}
            style={{ left: Math.max(0, frameBox.left), top: barTop }}
            // Keep the text selection (and so the picture's selection) when a button is pressed.
            onMouseDown={(event) => event.preventDefault()}
          >
            {onlyPicture && (
              <>
                <button type="button" className="pic-btn" onClick={() => editFree(onlyPicture)}>
                  <Crop size={15} /> Edit
                </button>
                <div className="pic-seg" role="group" aria-label="How the picture sits with the text">
                  {LAYERS.map(({ id, name, hint, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      className={cx('pic-btn', layer === id && 'is-active')}
                      aria-pressed={layer === id}
                      disabled={id === 'wrap' && !canWrap}
                      title={id === 'wrap' && !canWrap ? 'Needs a paragraph of text to flow around' : hint}
                      onClick={() => setLayer(onlyPicture, id)}
                    >
                      <Icon size={15} /> {name}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="pic-btn"
                  title="Put the picture back in line with the text"
                  onClick={() => settlePicture(onlyPicture)}
                >
                  <Pilcrow size={15} /> Put in text
                </button>
              </>
            )}
            {framedInline && (
              <>
                <button type="button" className="pic-btn" onClick={() => editInline(framedInline)}>
                  <Crop size={15} /> Edit
                </button>
                <div className="pic-seg" role="group" aria-label="Where the picture sits across the page">
                  {SIDES.map(({ id, hint, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      className={cx('pic-btn', inlineSide === id && 'is-active')}
                      aria-pressed={inlineSide === id}
                      aria-label={hint}
                      title={hint}
                      onClick={() => alignInline(framedInline, id)}
                    >
                      <Icon size={15} />
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="pic-btn"
                  title="Lift the picture out of the text, to put it anywhere on the page"
                  onClick={() => freeInline(framedInline)}
                >
                  <Move size={15} /> Move freely
                </button>
              </>
            )}
            <button
              type="button"
              className="pic-btn"
              aria-label="Delete"
              title="Delete"
              onClick={() => {
                if (framedInline) editor.chain().focus().deleteSelection().run()
                else remove(selected)
              }}
            >
              <Trash2 size={15} />
            </button>
          </div>
        )}
      </div>

      {guides.length > 0 &&
        page &&
        createPortal(
          guides.map((at) => <div key={at} className="ink-guide" style={{ left: columnLeft + at }} />),
          page,
        )}
    </>
  )
}

function shiftBox(box: Box, dx: number, dy: number): Box {
  return dx || dy ? { left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy } : box
}

/** In ordinary (non-drawing) use only a single free picture can be selected. */
function onlyPictureIn(selected: ReadonlySet<string>, overlay: Overlay[]): boolean {
  if (selected.size !== 1) return false
  const [id] = selected
  return overlay.some((o) => o.id === id && o.t === 'i')
}
