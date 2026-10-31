import type { Editor } from '@tiptap/react'
import { Check, Eraser, Hand, Highlighter, Lasso, Pen, Redo2, Undo2 } from 'lucide-react'
import { useEditorTick } from '../editor/Toolbar'
import { cx } from '../lib/util'
import { INK_COLORS, MARKER_COLORS, MARKER_SIZES, PEN_SIZES, type DrawSettings, type Tool } from './model'

const TOOLS: { id: Tool; label: string; icon: typeof Pen }[] = [
  { id: 'pen', label: 'Pen (P). Hold still at the end of a line to tidy it into a straight line or a clean shape', icon: Pen },
  { id: 'marker', label: 'Highlighter (H)', icon: Highlighter },
  { id: 'eraser', label: 'Eraser (E): removes whole strokes', icon: Eraser },
  {
    id: 'select',
    label: 'Select (L): draw a loop around handwriting, then drag or delete it',
    icon: Lasso,
  },
]

interface DrawBarProps {
  editor: Editor
  settings: DrawSettings
  onChange: (patch: Partial<DrawSettings>) => void
  onDone: () => void
}

/** The toolbar shown in place of the text tools while drawing. */
export function DrawBar({ editor, settings, onChange, onDone }: DrawBarProps) {
  useEditorTick(editor)
  const marker = settings.tool === 'marker'
  const inking = settings.tool === 'pen' || marker
  const colors = marker ? MARKER_COLORS : INK_COLORS
  const sizes = marker ? MARKER_SIZES : PEN_SIZES
  const color = marker ? settings.markerColor : settings.color
  const size = marker ? settings.markerSize : settings.size
  const touchScreen = navigator.maxTouchPoints > 0

  return (
    <div className="toolbar" role="toolbar" aria-label="Drawing">
      <div className="toolbar-inner">
        {TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className={cx('tool', settings.tool === tool.id && 'is-active')}
            title={tool.label}
            aria-label={tool.label}
            aria-pressed={settings.tool === tool.id}
            onClick={() => onChange({ tool: tool.id })}
          >
            <tool.icon size={17} />
          </button>
        ))}

        {/* Shown for every tool (greyed out when they don't apply) so the bar never changes size. */}
        <>
          <span className="tool-sep" aria-hidden="true" />
          {colors.map((value) => (
            <button
              key={value}
              type="button"
              className={cx('tool ink-color', inking && color === value && 'is-current')}
              title={value === 'auto' ? 'Black (white on a dark page)' : 'Colour'}
              aria-label={value === 'auto' ? 'Black' : `Colour ${value}`}
              aria-pressed={color === value}
              disabled={!inking}
              onClick={() => onChange(marker ? { markerColor: value } : { color: value })}
            >
              <span style={{ background: value === 'auto' ? 'var(--ink)' : value }} />
            </button>
          ))}
          {/* The pen has more colours than the highlighter; pad so both take the same room. */}
          {Array.from({ length: INK_COLORS.length - colors.length }, (_, i) => (
            <span key={i} className="tool ink-color is-blank" aria-hidden="true" />
          ))}
          <span className="tool-sep" aria-hidden="true" />
          {sizes.map((value, index) => (
            <button
              key={value}
              type="button"
              className={cx('tool ink-size', inking && size === index && 'is-active')}
              title={['Thin', 'Medium', 'Thick'][index]}
              aria-label={['Thin', 'Medium', 'Thick'][index]}
              aria-pressed={size === index}
              disabled={!inking}
              onClick={() => onChange(marker ? { markerSize: index } : { size: index })}
            >
              <span style={{ width: 5 + index * 4, height: 5 + index * 4 }} />
            </button>
          ))}
        </>

        {touchScreen && (
          <>
            <span className="tool-sep" aria-hidden="true" />
            <button
              type="button"
              className={cx('tool', settings.finger && 'is-active')}
              title="Draw with a finger. When off, fingers scroll and only a pen draws."
              aria-label="Draw with a finger"
              aria-pressed={settings.finger}
              onClick={() => onChange({ finger: !settings.finger })}
            >
              <Hand size={17} />
            </button>
          </>
        )}

        <span className="tool-sep" aria-hidden="true" />
        <button
          type="button"
          className="tool"
          title="Undo"
          aria-label="Undo"
          disabled={!editor.can().undo()}
          onClick={() => editor.commands.undo()}
        >
          <Undo2 size={17} />
        </button>
        <button
          type="button"
          className="tool"
          title="Redo"
          aria-label="Redo"
          disabled={!editor.can().redo()}
          onClick={() => editor.commands.redo()}
        >
          <Redo2 size={17} />
        </button>

        <span className="tool-sep" aria-hidden="true" />
        <button type="button" className="tool is-done" title="Finish drawing (Esc)" onClick={onDone}>
          <Check size={16} /> Done
        </button>
      </div>
    </div>
  )
}
