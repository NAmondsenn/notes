import { useEffect } from 'react'
import { X } from 'lucide-react'

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)

/** Turn "Mod+Shift+7" into the keys for this device: "⇧⌘7" on a Mac, "Ctrl+Shift+7" elsewhere. */
function keysFor(combo: string): string[] {
  return combo.split('+').map((key) => {
    if (key === 'Mod') return IS_MAC ? '⌘' : 'Ctrl'
    if (key === 'Shift') return IS_MAC ? '⇧' : 'Shift'
    if (key === 'Alt') return IS_MAC ? '⌥' : 'Alt'
    return key
  })
}

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: 'Text',
    items: [
      ['Bold', 'Mod+B'],
      ['Italic', 'Mod+I'],
      ['Underline', 'Mod+U'],
      ['Strikethrough', 'Mod+Shift+S'],
      ['Highlight', 'Mod+Shift+H'],
      ['Key fact', 'Mod+Shift+K'],
      ['Superscript', 'Mod+.'],
      ['Subscript', 'Mod+,'],
      ['Inline code', 'Mod+E'],
      ['Bigger text', 'Mod+Shift+.'],
      ['Smaller text', 'Mod+Shift+,'],
      ['Clear formatting', 'Mod+\\'],
      ['Add or edit a link', 'Mod+K'],
      ['Equation', 'Mod+Shift+M'],
    ],
  },
  {
    title: 'Paragraphs',
    items: [
      ['Normal text', 'Mod+Alt+0'],
      ['Heading 1, 2 or 3', 'Mod+Alt+1'],
      ['Bulleted list', 'Mod+Shift+8'],
      ['Numbered list', 'Mod+Shift+7'],
      ['Checklist', 'Mod+Shift+9'],
      ['Quote', 'Mod+Shift+B'],
      ['Code block', 'Mod+Alt+C'],
      ['Align left, centre, right', 'Mod+Shift+L'],
      ['Justify', 'Mod+Shift+J'],
      ['Indent a list item', 'Tab'],
      ['Outdent a list item', 'Shift+Tab'],
      ['Line break without a new paragraph', 'Shift+Enter'],
    ],
  },
  {
    title: 'Notes',
    items: [
      ['Undo', 'Mod+Z'],
      ['Redo', 'Mod+Shift+Z'],
      ['Save now', 'Mod+S'],
      ['New note', 'Mod+Alt+N'],
      ['Jump to a note by name', 'Mod+O'],
      ['Search all notes', 'Mod+Shift+F'],
      ['Find in this note', 'Mod+F'],
      ['Find and replace', 'Mod+Alt+F'],
      ['Show or hide the sidebar', 'Mod+Alt+S'],
      ['Show or hide the outline', 'Mod+Alt+O'],
      ['Print or save as PDF', 'Mod+P'],
      ['Show these shortcuts', 'Mod+/'],
    ],
  },
  {
    title: 'Drawing',
    items: [
      ['Start or stop drawing', 'Mod+Shift+D'],
      ['Pen', 'P'],
      ['Highlighter', 'H'],
      ['Eraser', 'E'],
      ['Select (lasso)', 'L'],
      ['Tidy a line or shape', 'Hold'],
      ['Delete what is selected', 'Delete'],
      ['Finish drawing', 'Esc'],
    ],
  },
  {
    title: 'Pictures',
    items: [
      ['Nudge the selected picture', 'Arrows'],
      ['Nudge it further', 'Shift+Arrows'],
      ['Place it without snapping to the guides', 'Alt'],
      ['Delete the selected picture', 'Delete'],
      ['Deselect', 'Esc'],
    ],
  },
]

const NOTES: Record<string, string> = {
  'Heading 1, 2 or 3': 'use 1, 2 or 3',
  'Align left, centre, right': 'use L, E or R; works in the title too',
  'Place it without snapping to the guides': 'hold while dragging',
  'Tidy a line or shape': 'keep the pen still at the end of the stroke',
  Equation: 'or type $x^2$',
}

/** A cheat sheet of every keyboard shortcut, written for the device it is shown on. */
export function Shortcuts({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="dialog shortcuts" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <div className="shortcuts-head">
          <h2 className="dialog-title">Keyboard shortcuts</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="shortcuts-body">
          {GROUPS.map((group) => (
            <section key={group.title} className="shortcuts-group">
              <h3>{group.title}</h3>
              {group.items.map(([label, combo]) => (
                <div key={label} className="shortcut">
                  <span>
                    {label}
                    {NOTES[label] && <em> ({NOTES[label]})</em>}
                  </span>
                  <span className="keys">
                    {keysFor(combo).map((key, i) => (
                      <kbd key={i}>{key}</kbd>
                    ))}
                  </span>
                </div>
              ))}
            </section>
          ))}
        </div>
        {IS_MAC && <p className="shortcuts-note">Ctrl+B, Ctrl+I and Ctrl+U also work for bold, italic and underline.</p>}
      </div>
    </div>
  )
}
