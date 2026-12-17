import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronRight, Pipette } from 'lucide-react'
import { hexToHsv, hsvToHex, toHex, type Hsv } from '../lib/color'
import { inDemo } from '../lib/demoMode'
import { cx } from '../lib/util'

export interface Swatch {
  label: string
  value: string
}

interface ColorPanelProps {
  presets: Swatch[]
  /** How many swatches per row. */
  columns: number
  /** The colour in use now, if any. */
  value: string | null
  /** Shows a "no colour" choice with this name (e.g. "Default colour"). */
  noneLabel?: string
  /** Where this panel remembers colours made with the wheel. */
  recentKey: string
  onPick: (value: string | null) => void
}

const RECENT_LIMIT = 8

function readRecent(key: string): string[] {
  if (inDemo()) return []
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(list) ? list.filter((c): c is string => typeof c === 'string' && toHex(c) != null) : []
  } catch {
    return []
  }
}

function rememberRecent(key: string, color: string): string[] {
  const next = [color, ...readRecent(key).filter((c) => c !== color)].slice(0, RECENT_LIMIT)
  // The demo keeps nothing on the device.
  if (inDemo()) return next
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    // Not being able to remember a colour is harmless.
  }
  return next
}

/** A round hue-and-saturation picker with a brightness slider underneath. */
function ColorWheel({ hsv, onChange }: { hsv: Hsv; onChange: (next: Hsv) => void }) {
  const wheel = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const pick = (event: ReactPointerEvent) => {
    const rect = wheel.current!.getBoundingClientRect()
    const x = event.clientX - (rect.left + rect.width / 2)
    const y = event.clientY - (rect.top + rect.height / 2)
    // Hue runs clockwise from the top, like the gradient it is drawn with.
    let h = (Math.atan2(y, x) * 180) / Math.PI + 90
    if (h < 0) h += 360
    onChange({ h, s: Math.min(1, Math.hypot(x, y) / (rect.width / 2)), v: hsv.v || 1 })
  }

  const angle = (hsv.h * Math.PI) / 180
  const thumb = {
    left: `${50 + Math.sin(angle) * hsv.s * 50}%`,
    top: `${50 - Math.cos(angle) * hsv.s * 50}%`,
    background: hsvToHex(hsv),
  }

  return (
    <div className="wheel-wrap">
      <div
        ref={wheel}
        className="wheel"
        role="img"
        aria-label="Colour wheel"
        onPointerDown={(event) => {
          dragging.current = true
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {
            // Without capture the drag still works while the pointer stays over the wheel.
          }
          pick(event)
        }}
        onPointerMove={(event) => dragging.current && pick(event)}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
      >
        <div className="wheel-shade" style={{ opacity: 1 - hsv.v }} />
        <div className="wheel-thumb" style={thumb} />
      </div>
      <input
        className="wheel-brightness"
        type="range"
        min={0}
        max={100}
        value={Math.round(hsv.v * 100)}
        aria-label="Brightness"
        style={{ background: `linear-gradient(to right, #000000, ${hsvToHex({ ...hsv, v: 1 })})` }}
        onChange={(event) => onChange({ ...hsv, v: Number(event.target.value) / 100 })}
      />
    </div>
  )
}

/** Preset colours, colours used recently, and a colour wheel for anything else. */
export function ColorPanel({ presets, columns, value, noneLabel, recentKey, onPick }: ColorPanelProps) {
  const current = toHex(value)
  const [recent, setRecent] = useState(() => readRecent(recentKey))
  const isCustom = current != null && !presets.some((p) => p.value === current)
  const [custom, setCustom] = useState(isCustom)
  // Start the wheel on the colour in use if it came from the wheel, otherwise somewhere bright.
  const [hsv, setHsv] = useState<Hsv>(() => (isCustom && current ? hexToHsv(current) : { h: 215, s: 0.72, v: 0.92 }))
  const [typed, setTyped] = useState<string | null>(null)
  const hex = hsvToHex(hsv)

  const swatch = (color: string, label: string) => (
    <button
      key={color}
      type="button"
      className={cx('swatch', current === color && 'is-current')}
      style={{ background: color }}
      title={label}
      aria-label={label}
      onClick={() => onPick(color)}
    />
  )

  const applyCustom = () => {
    setRecent(rememberRecent(recentKey, hex))
    onPick(hex)
  }

  return (
    <div className="color-panel">
      {noneLabel && (
        <button type="button" className="color-none" onClick={() => onPick(null)}>
          <span className={cx('swatch is-none', current == null && 'is-current')} />
          {noneLabel}
        </button>
      )}

      <div className="swatch-grid" style={{ gridTemplateColumns: `repeat(${columns}, var(--swatch-size))` }}>
        {presets.map((preset) => swatch(preset.value, preset.label))}
      </div>

      {recent.length > 0 && (
        <>
          <div className="color-heading">Recent</div>
          <div className="swatch-grid" style={{ gridTemplateColumns: `repeat(${columns}, var(--swatch-size))` }}>
            {recent.map((color) => swatch(color, color))}
          </div>
        </>
      )}

      <button type="button" className="color-more" aria-expanded={custom} onClick={() => setCustom((open) => !open)}>
        <Pipette size={14} /> More colours
        <ChevronRight size={14} className={cx('chev', custom && 'is-open')} />
      </button>

      {custom && (
        <div className="color-custom">
          <ColorWheel
            hsv={hsv}
            onChange={(next) => {
              setHsv(next)
              setTyped(null)
            }}
          />
          <div className="color-custom-row">
            <span className="color-preview" style={{ background: hex }} />
            <input
              className="field color-hex"
              value={typed ?? hex}
              aria-label="Colour code"
              maxLength={7}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => {
                setTyped(event.target.value)
                const parsed = toHex(event.target.value)
                if (parsed) setHsv(hexToHsv(parsed))
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  applyCustom()
                }
              }}
            />
            <button type="button" className="btn is-primary color-use" onClick={applyCustom}>
              Use
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
