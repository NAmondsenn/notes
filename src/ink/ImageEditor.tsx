import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Crop, Eraser, Pen, Type, Undo2 } from 'lucide-react'
import { cx, useLatest } from '../lib/util'
import { pathThrough, simplify } from './model'

interface Line {
  kind: 'line'
  id: number
  points: number[]
  color: string
  width: number
}

interface Label {
  kind: 'label'
  id: number
  x: number
  y: number
  text: string
  color: string
  size: number
}

type Item = Line | Label

interface Area {
  x: number
  y: number
  w: number
  h: number
}

interface Snapshot {
  items: Item[]
  crop: Area
}

type EditorTool = 'crop' | 'draw' | 'text' | 'erase'

type Drag =
  | { kind: 'line'; pointer: number; points: number[] }
  | { kind: 'erase'; pointer: number }
  | { kind: 'label'; pointer: number; id: number; x: number; y: number; from: Label; moved: boolean }
  | { kind: 'crop'; pointer: number; edge: string; x: number; y: number; from: Area }

const TOOLS: { id: EditorTool; label: string; icon: typeof Pen }[] = [
  { id: 'crop', label: 'Crop', icon: Crop },
  { id: 'draw', label: 'Draw', icon: Pen },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'erase', label: 'Erase', icon: Eraser },
]

const COLORS = ['#e03131', '#f08c00', '#2f9e44', '#1971c2', '#111111', '#ffffff']
const EDGES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif'
const LINE_HEIGHT = 1.2
const MAX_OUTPUT_SIDE = 2400
const MIN_CROP = 16

/** A light edge behind dark text and a dark one behind light text, so labels read on any picture. */
function haloFor(color: string): string {
  return color === '#ffffff' || color === '#f08c00' ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.9)'
}

let ruler: CanvasRenderingContext2D | null = null

function labelBox(label: Label): Area {
  ruler ??= document.createElement('canvas').getContext('2d')
  const lines = label.text.split('\n')
  let width = label.size
  if (ruler) {
    ruler.font = `600 ${label.size}px ${FONT}`
    for (const line of lines) width = Math.max(width, ruler.measureText(line).width)
  }
  return { x: label.x, y: label.y, w: width, h: lines.length * label.size * LINE_HEIGHT }
}

function distanceToLine(points: number[], x: number, y: number): number {
  let best = Infinity
  const n = points.length / 2
  if (n === 1) return Math.hypot(x - points[0], y - points[1])
  for (let i = 0; i < n - 1; i++) {
    const ax = points[i * 2]
    const ay = points[i * 2 + 1]
    const dx = points[i * 2 + 2] - ax
    const dy = points[i * 2 + 3] - ay
    const lengthSq = dx * dx + dy * dy
    const t = lengthSq ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSq)) : 0
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)))
  }
  return best
}

function loadPicture(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    // Needed to read back pictures that came from another website.
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('load'))
    img.src = src
  })
}

interface ImageEditorProps {
  src: string
  onCancel: () => void
  onSave: (src: string, size: { w: number; h: number }) => void
}

/** Full-screen editor for one picture: crop it, draw on it, and add text. */
export default function ImageEditor({ src, onCancel, onSave }: ImageEditorProps) {
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [failed, setFailed] = useState(false)
  const [tool, setTool] = useState<EditorTool>('crop')
  const [color, setColor] = useState(COLORS[0])
  const [size, setSize] = useState(1)
  const [items, setItems] = useState<Item[]>([])
  const [crop, setCrop] = useState<Area>({ x: 0, y: 0, w: 1, h: 1 })
  const [past, setPast] = useState<Snapshot[]>([])
  const [typing, setTyping] = useState<Label | null>(null)
  const [room, setRoom] = useState({ w: 0, h: 0 })

  const bodyRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const liveRef = useRef<SVGPathElement>(null)
  const drag = useRef<Drag | null>(null)
  const nextId = useRef(1)
  const itemsRef = useLatest(items)
  const cropRef = useLatest(crop)
  const typingRef = useLatest(typing)

  useEffect(() => {
    let alive = true
    loadPicture(src).then(
      (img) => {
        if (!alive) return
        setImage(img)
        setCrop({ x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight })
      },
      () => alive && setFailed(true),
    )
    return () => {
      alive = false
    }
  }, [src])

  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = () => setRoom({ w: body.clientWidth - 32, h: body.clientHeight - 32 })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [])

  const W = image?.naturalWidth ?? 1
  const H = image?.naturalHeight ?? 1
  const fit = Math.max(0.01, Math.min(room.w / W, room.h / H, 3))
  const unit = Math.max(W, H)
  const penWidth = Math.max(2, unit / 400) * [1, 2, 4][size]
  const textSize = Math.max(12, unit / 28) * [0.7, 1, 1.5][size]

  const remember = () => setPast((list) => [...list.slice(-49), { items: itemsRef.current, crop: cropRef.current }])

  const undo = () => {
    const last = past[past.length - 1]
    if (!last) return
    setItems(last.items)
    setCrop(last.crop)
    setPast(past.slice(0, -1))
    setTyping(null)
  }

  const pointOf = (event: { clientX: number; clientY: number }): [number, number] => {
    const rect = stageRef.current!.getBoundingClientRect()
    return [(event.clientX - rect.left) / fit, (event.clientY - rect.top) / fit]
  }

  const itemAt = (x: number, y: number): Item | null => {
    const all = itemsRef.current
    for (let i = all.length - 1; i >= 0; i--) {
      const item = all[i]
      if (item.kind === 'label') {
        const box = labelBox(item)
        if (x >= box.x - 4 && x <= box.x + box.w + 4 && y >= box.y - 4 && y <= box.y + box.h + 4) return item
      } else if (distanceToLine(item.points, x, y) <= item.width / 2 + 6 / fit) {
        return item
      }
    }
    return null
  }

  const eraseAt = (x: number, y: number) => {
    const hit = itemAt(x, y)
    if (hit) setItems((list) => list.filter((item) => item.id !== hit.id))
  }

  /** Keep what was typed (or drop the label if it is empty). */
  const finishTyping = (value: string) => {
    const current = typingRef.current
    if (!current) return
    setTyping(null)
    const text = value.replace(/\s+$/, '')
    const existed = itemsRef.current.some((item) => item.id === current.id)
    if (!text && !existed) return
    remember()
    setItems((list) =>
      text
        ? existed
          ? list.map((item) => (item.id === current.id ? { ...current, text } : item))
          : [...list, { ...current, text }]
        : list.filter((item) => item.id !== current.id),
    )
  }

  const down = (event: ReactPointerEvent) => {
    if (!image || drag.current || (event.pointerType === 'mouse' && event.button !== 0)) return
    const [x, y] = pointOf(event)

    if (typingRef.current) {
      // Clicking away from a label being typed just finishes it.
      const field = stageRef.current?.querySelector('textarea')
      finishTyping(field?.value ?? typingRef.current.text)
      return
    }

    event.preventDefault()
    try {
      stageRef.current?.setPointerCapture(event.pointerId)
    } catch {
      // The pointer may already have lifted; the gesture still ends on pointerup.
    }

    if (tool === 'draw') {
      const path = liveRef.current
      if (path) {
        path.setAttribute('stroke', color)
        path.setAttribute('stroke-width', String(penWidth))
      }
      drag.current = { kind: 'line', pointer: event.pointerId, points: [x, y] }
    } else if (tool === 'erase') {
      remember()
      drag.current = { kind: 'erase', pointer: event.pointerId }
      eraseAt(x, y)
    } else if (tool === 'text') {
      const hit = itemAt(x, y)
      if (hit?.kind === 'label') {
        drag.current = { kind: 'label', pointer: event.pointerId, id: hit.id, x, y, from: hit, moved: false }
      } else {
        setTyping({ kind: 'label', id: nextId.current++, x, y: y - textSize / 2, text: '', color, size: textSize })
      }
    } else {
      // Only the crop frame itself responds: its edges resize it, its middle moves it.
      const target = event.target as HTMLElement
      const edge = target.dataset.edge ?? (target.closest('.ie-crop') ? 'move' : null)
      if (!edge) return
      remember()
      drag.current = { kind: 'crop', pointer: event.pointerId, edge, x, y, from: cropRef.current }
    }
  }

  const move = (event: ReactPointerEvent) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    const [x, y] = pointOf(event)

    if (d.kind === 'line') {
      const n = d.points.length
      if (Math.hypot(x - d.points[n - 2], y - d.points[n - 1]) >= 0.5 / fit) d.points.push(x, y)
      liveRef.current?.setAttribute('d', pathThrough(d.points))
    } else if (d.kind === 'erase') {
      eraseAt(x, y)
    } else if (d.kind === 'label') {
      if (!d.moved && Math.hypot(x - d.x, y - d.y) < 4 / fit) return
      if (!d.moved) remember()
      d.moved = true
      const moved = { ...d.from, x: d.from.x + x - d.x, y: d.from.y + y - d.y }
      setItems((list) => list.map((item) => (item.id === d.id ? moved : item)))
    } else {
      const dx = x - d.x
      const dy = y - d.y
      const from = d.from
      let left = from.x
      let top = from.y
      let right = from.x + from.w
      let bottom = from.y + from.h
      if (d.edge === 'move') {
        const mx = Math.max(-from.x, Math.min(dx, W - right))
        const my = Math.max(-from.y, Math.min(dy, H - bottom))
        left += mx
        right += mx
        top += my
        bottom += my
      } else {
        if (d.edge.includes('w')) left = Math.max(0, Math.min(left + dx, right - MIN_CROP))
        if (d.edge.includes('e')) right = Math.min(W, Math.max(right + dx, left + MIN_CROP))
        if (d.edge.includes('n')) top = Math.max(0, Math.min(top + dy, bottom - MIN_CROP))
        if (d.edge.includes('s')) bottom = Math.min(H, Math.max(bottom + dy, top + MIN_CROP))
      }
      setCrop({ x: left, y: top, w: right - left, h: bottom - top })
    }
  }

  const up = (event: ReactPointerEvent) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    drag.current = null
    if (d.kind === 'line') {
      liveRef.current?.setAttribute('d', '')
      if (event.type === 'pointercancel') return
      remember()
      const line: Line = {
        kind: 'line',
        id: nextId.current++,
        points: simplify(d.points, 0.4 / fit),
        color,
        width: penWidth,
      }
      setItems((list) => [...list, line])
    } else if (d.kind === 'label' && !d.moved) {
      // A click on a label, not a drag: edit its text.
      setTyping(d.from)
    }
  }

  const save = () => {
    if (!image) return
    const field = stageRef.current?.querySelector('textarea')
    let final = itemsRef.current
    const open = typingRef.current
    if (open && field?.value.trim()) {
      const label = { ...open, text: field.value.replace(/\s+$/, '') }
      final = final.some((item) => item.id === open.id)
        ? final.map((item) => (item.id === open.id ? label : item))
        : [...final, label]
    }

    const area = cropRef.current
    const shrink = Math.min(1, MAX_OUTPUT_SIDE / Math.max(area.w, area.h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(area.w * shrink))
    canvas.height = Math.max(1, Math.round(area.h * shrink))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const jpeg = /^data:image\/jpe?g/i.test(src)
    if (jpeg) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.scale(shrink, shrink)
    ctx.translate(-area.x, -area.y)
    ctx.drawImage(image, 0, 0, W, H)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const item of final) {
      if (item.kind === 'line') {
        ctx.strokeStyle = item.color
        ctx.lineWidth = item.width
        ctx.stroke(new Path2D(pathThrough(item.points)))
      } else {
        ctx.font = `600 ${item.size}px ${FONT}`
        ctx.textBaseline = 'alphabetic'
        ctx.lineWidth = item.size / 6
        ctx.strokeStyle = haloFor(item.color)
        ctx.fillStyle = item.color
        item.text.split('\n').forEach((line, i) => {
          const baseline = item.y + item.size + i * item.size * LINE_HEIGHT
          ctx.strokeText(line, item.x, baseline)
          ctx.fillText(line, item.x, baseline)
        })
      }
    }
    try {
      const out = jpeg ? canvas.toDataURL('image/jpeg', 0.9) : canvas.toDataURL('image/png')
      onSave(out, { w: canvas.width, h: canvas.height })
    } catch {
      setFailed(true)
    }
  }

  const undoRef = useLatest(undo)
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !typingRef.current) {
        event.preventDefault()
        event.stopPropagation()
        undoRef.current()
      }
    }
    // Capture, so undo here doesn't also undo something in the note underneath.
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [typingRef, undoRef])

  const cropped = image != null && (crop.x > 0 || crop.y > 0 || crop.w < W || crop.h < H)
  const styled = tool === 'draw' || tool === 'text'

  return (
    <div className="ie" role="dialog" aria-modal="true" aria-label="Edit picture">
      <header className="ie-bar">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <div className="ie-tools">
          {TOOLS.map((each) => (
            <button
              key={each.id}
              type="button"
              className={cx('tool ie-tool', tool === each.id && 'is-active')}
              aria-pressed={tool === each.id}
              onClick={() => {
                if (typing) finishTyping(stageRef.current?.querySelector('textarea')?.value ?? '')
                setTool(each.id)
              }}
            >
              <each.icon size={16} /> {each.label}
            </button>
          ))}
          {/* Always shown (greyed out when they don't apply) so the tools never move under the pointer. */}
          <span className="tool-sep" aria-hidden="true" />
          {COLORS.map((value) => (
            <button
              key={value}
              type="button"
              className={cx('tool ink-color', styled && color === value && 'is-current')}
              aria-label={`Colour ${value}`}
              aria-pressed={color === value}
              disabled={!styled}
              onClick={() => setColor(value)}
            >
              <span style={{ background: value }} />
            </button>
          ))}
          <span className="tool-sep" aria-hidden="true" />
          {['Small', 'Medium', 'Large'].map((label, index) => (
            <button
              key={label}
              type="button"
              className={cx('tool ink-size', styled && size === index && 'is-active')}
              title={label}
              aria-label={label}
              aria-pressed={size === index}
              disabled={!styled}
              onClick={() => setSize(index)}
            >
              <span style={{ width: 5 + index * 4, height: 5 + index * 4 }} />
            </button>
          ))}
          <span className="tool-sep" aria-hidden="true" />
          <button type="button" className="tool" title="Undo" aria-label="Undo" disabled={!past.length} onClick={undo}>
            <Undo2 size={17} />
          </button>
        </div>
        <button type="button" className="btn is-primary" disabled={!image} onClick={save}>
          Done
        </button>
      </header>

      <div className="ie-body" ref={bodyRef}>
        {failed ? (
          <p className="ie-note">
            This picture can’t be edited here. Pictures pasted as a link to another website have to be saved and added
            again as a file first.
          </p>
        ) : !image ? null : (
          <div
            ref={stageRef}
            className={cx('ie-stage', `is-${tool}`)}
            style={{ width: W * fit, height: H * fit }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <img src={src} alt="" draggable={false} />
            <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
              {items.map((item) =>
                item.kind === 'line' ? (
                  <path key={item.id} d={pathThrough(item.points)} stroke={item.color} strokeWidth={item.width} />
                ) : typing?.id === item.id ? null : (
                  <text
                    key={item.id}
                    x={item.x}
                    y={item.y + item.size}
                    fill={item.color}
                    stroke={haloFor(item.color)}
                    strokeWidth={item.size / 6}
                    style={{ font: `600 ${item.size}px ${FONT}` }}
                  >
                    {item.text.split('\n').map((line, i) => (
                      <tspan key={i} x={item.x} dy={i ? item.size * LINE_HEIGHT : 0}>
                        {line || ' '}
                      </tspan>
                    ))}
                  </text>
                ),
              )}
              <path ref={liveRef} />
            </svg>

            {(tool === 'crop' || cropped) && (
              <div
                className={cx('ie-crop', tool === 'crop' && 'is-active')}
                style={{ left: crop.x * fit, top: crop.y * fit, width: crop.w * fit, height: crop.h * fit }}
              >
                {tool === 'crop' &&
                  EDGES.map((edge) => <span key={edge} className={`ie-edge is-${edge}`} data-edge={edge} />)}
              </div>
            )}

            {typing && (
              <textarea
                key={typing.id}
                className="ie-typing"
                autoFocus
                defaultValue={typing.text}
                rows={Math.max(1, typing.text.split('\n').length)}
                spellCheck={false}
                style={{
                  left: typing.x * fit,
                  top: typing.y * fit,
                  color: typing.color,
                  font: `600 ${typing.size * fit}px/${LINE_HEIGHT} ${FONT}`,
                  textShadow: `0 0 ${Math.max(2, (typing.size * fit) / 10)}px ${haloFor(typing.color)}`,
                }}
                onPointerDown={(event) => event.stopPropagation()}
                onInput={(event) => {
                  const field = event.currentTarget
                  field.rows = Math.max(1, field.value.split('\n').length)
                  field.cols = Math.max(4, ...field.value.split('\n').map((line) => line.length + 1))
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    finishTyping(event.currentTarget.value)
                  } else if (event.key === 'Escape') {
                    setTyping(null)
                  }
                }}
                onBlur={(event) => finishTyping(event.currentTarget.value)}
              />
            )}
          </div>
        )}
      </div>

      <p className="ie-hint">
        {tool === 'crop' && 'Drag the corners or edges to crop.'}
        {tool === 'draw' && 'Draw on the picture.'}
        {tool === 'text' && 'Click where the text should go. Enter finishes; drag a label to move it.'}
        {tool === 'erase' && 'Click or drag over a line or label to remove it.'}
      </p>
    </div>
  )
}
