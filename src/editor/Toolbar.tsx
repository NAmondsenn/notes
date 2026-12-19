import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import type { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import {
  Baseline,
  Bold,
  Bookmark,
  ChevronDown,
  Code,
  ExternalLink,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListIndentDecrease,
  ListIndentIncrease,
  ListOrdered,
  ListTodo,
  Minus,
  Pen,
  Plus,
  Redo2,
  RemoveFormatting,
  Sigma,
  Strikethrough,
  Subscript,
  Superscript,
  Table as TableIcon,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignJustify,
  TextAlignStart,
  Type,
  Underline,
  Undo2,
  Unlink,
} from 'lucide-react'
import { ColorPanel } from '../components/ColorPanel'
import { Dropdown, MenuDivider, MenuItem, Popover } from '../components/Popover'
import type { TitleAlign } from '../lib/types'
import { cx } from '../lib/util'
import {
  DEFAULT_FONT_SIZE,
  FONTS,
  FONT_SIZES,
  HIGHLIGHT_COLORS,
  TEXT_COLORS,
  cleanFontSize,
  canStepFontSize,
  parseFontPt,
  stepFontSize,
  selectedImage,
} from './extensions'

const ICON = 17
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)
const MOD = IS_MAC ? '⌘' : 'Ctrl+'
const SHIFT = IS_MAC ? '⇧' : 'Shift+'

/** Re-render whenever the editor's content or selection changes. */
export function useEditorTick(editor: Editor) {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    editor.on('transaction', tick)
    return () => {
      editor.off('transaction', tick)
    }
  }, [editor])
}

interface ToolProps {
  label: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
  className?: string
  buttonRef?: (el: HTMLElement | null) => void
  expanded?: boolean
}

function Tool({ label, active, disabled, onClick, children, className, buttonRef, expanded }: ToolProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={cx('tool', active && 'is-active', className)}
      title={label}
      aria-label={label}
      aria-pressed={active}
      aria-expanded={expanded}
      disabled={disabled}
      // Don't let the button take focus, so the selection stays in the document.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function Sep() {
  return <span className="tool-sep" aria-hidden="true" />
}

const STYLES = [
  { id: 'paragraph', label: 'Normal text' },
  { id: 'h1', label: 'Heading 1' },
  { id: 'h2', label: 'Heading 2' },
  { id: 'h3', label: 'Heading 3' },
  { id: 'quote', label: 'Quote' },
  { id: 'code', label: 'Code block' },
] as const

type StyleId = (typeof STYLES)[number]['id']

function currentStyle(editor: Editor): StyleId {
  if (editor.isActive('heading', { level: 1 })) return 'h1'
  if (editor.isActive('heading', { level: 2 })) return 'h2'
  if (editor.isActive('heading', { level: 3 })) return 'h3'
  if (editor.isActive('codeBlock')) return 'code'
  if (editor.isActive('blockquote')) return 'quote'
  return 'paragraph'
}

function applyStyle(editor: Editor, id: StyleId) {
  const chain = editor.chain().focus()
  if (id !== 'quote' && editor.isActive('blockquote')) chain.lift('blockquote')
  switch (id) {
    case 'paragraph':
      chain.setParagraph().run()
      break
    case 'h1':
      chain.setHeading({ level: 1 }).run()
      break
    case 'h2':
      chain.setHeading({ level: 2 }).run()
      break
    case 'h3':
      chain.setHeading({ level: 3 }).run()
      break
    case 'quote':
      if (editor.isActive('blockquote')) chain.run()
      else chain.setParagraph().setBlockquote().run()
      break
    case 'code':
      chain.setCodeBlock().run()
      break
  }
}

const ALIGNMENTS = [
  { id: 'left', label: 'Align left', icon: TextAlignStart },
  { id: 'center', label: 'Align centre', icon: TextAlignCenter },
  { id: 'right', label: 'Align right', icon: TextAlignEnd },
  { id: 'justify', label: 'Justify', icon: TextAlignJustify },
] as const

function normaliseUrl(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  if (/^(https?:|mailto:|tel:)/i.test(value)) return value
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`
  return `https://${value}`
}

function LinkTool({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [url, setUrl] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const active = editor.isActive('link')

  const show = () => {
    setUrl((editor.getAttributes('link').href as string | undefined) ?? '')
    setOpen(true)
  }
  const close = () => setOpen(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        show()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (!open) return
    const id = window.setTimeout(() => {
      input.current?.focus()
      input.current?.select()
    }, 0)
    return () => window.clearTimeout(id)
  }, [open])

  const apply = () => {
    const href = normaliseUrl(url)
    if (!href) return
    if (editor.state.selection.empty && !active) {
      // Nothing selected: insert the address itself as the link text.
      editor
        .chain()
        .focus()
        .insertContent({ type: 'text', text: url.trim(), marks: [{ type: 'link', attrs: { href } }] })
        .run()
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    }
    close()
  }

  const remove = () => {
    editor.chain().focus().extendMarkRange('link').unsetLink().run()
    close()
  }

  return (
    <>
      <Tool
        label={`Link (${MOD}K)`}
        active={active}
        expanded={open}
        buttonRef={setAnchor}
        onClick={() => (open ? close() : show())}
      >
        <LinkIcon size={ICON} />
      </Tool>
      <Popover open={open} anchor={anchor} onClose={close} className="link-pop">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            apply()
          }}
        >
          <input
            ref={input}
            className="field"
            value={url}
            placeholder="Paste or type a link"
            aria-label="Link address"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => setUrl(e.target.value)}
          />
          <div className="link-actions">
            {active && (
              <>
                <button type="button" className="btn is-quiet" onClick={remove}>
                  <Unlink size={15} /> Remove
                </button>
                <a
                  className="btn is-quiet"
                  href={(editor.getAttributes('link').href as string | undefined) ?? '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink size={15} /> Open
                </a>
              </>
            )}
            <span className="spacer" />
            <button type="submit" className="btn is-primary" disabled={!normaliseUrl(url)}>
              {active ? 'Update' : 'Add link'}
            </button>
          </div>
        </form>
      </Popover>
    </>
  )
}

/** The size menu: type any size (to one decimal place), or pick a common one. */
function SizeMenu({ current, onPick }: { current: number | null; onPick: (size: number) => void }) {
  const [typed, setTyped] = useState(current != null ? String(current) : '')
  const input = useRef<HTMLInputElement>(null)
  const size = cleanFontSize(typed)

  useEffect(() => {
    // On a touch screen this would bring the keyboard up over the list of sizes.
    if (window.matchMedia('(pointer: coarse)').matches) return
    const id = window.setTimeout(() => {
      input.current?.focus()
      input.current?.select()
    }, 0)
    return () => window.clearTimeout(id)
  }, [])

  return (
    <>
      <form
        className="size-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (size != null) onPick(size)
        }}
      >
        <input
          ref={input}
          className="field"
          value={typed}
          inputMode="decimal"
          aria-label="Font size in points"
          placeholder="Size"
          autoComplete="off"
          onChange={(e) => setTyped(e.target.value.replace(/[^\d.,]/g, '').slice(0, 6))}
        />
        <span className="size-unit">pt</span>
      </form>
      <MenuDivider />
      {FONT_SIZES.map((s) => (
        <MenuItem key={s} label={String(s)} checked={current === s} onSelect={() => onPick(s)} />
      ))}
    </>
  )
}

interface ToolbarProps {
  editor: Editor
  onInsertImage: () => void
  onInsertPdf: () => void
  onDraw: () => void
  /** Set while the caret is in the note's title: alignment then applies to the title. */
  titleAlign?: TitleAlign
  onAlignTitle: (align: TitleAlign) => void
}

export function Toolbar({ editor, onInsertImage, onInsertPdf, onDraw, titleAlign, onAlignTitle }: ToolbarProps) {
  useEditorTick(editor)

  const style = currentStyle(editor)
  const textStyle = editor.getAttributes('textStyle') as {
    color?: string | null
    fontFamily?: string | null
    fontSize?: string | null
  }
  const font = FONTS.find((f) => f.css === (textStyle.fontFamily ?? null)) ?? FONTS[0]
  const size = parseFontPt(textStyle.fontSize)
  const highlight = editor.isActive('highlight')
    ? ((editor.getAttributes('highlight').color as string | undefined) ?? HIGHLIGHT_COLORS[0].value)
    : null
  const { selection } = editor.state
  const keyFact =
    selection instanceof NodeSelection ? !!selection.node.attrs.keyFact : editor.isActive('keyFact')
  // Alignment goes to the title while the caret is there, to a picture when one is selected, else to the text.
  const image = titleAlign ? null : selectedImage(editor)
  const align =
    (titleAlign
      ? ALIGNMENTS.find((a) => a.id === titleAlign)
      : image
        ? ALIGNMENTS.find((a) => a.id === image.align)
        : ALIGNMENTS.find((a) => editor.isActive({ textAlign: a.id }))) ?? ALIGNMENTS[0]
  const AlignIcon = align.icon
  const inList = editor.isActive('listItem') || editor.isActive('taskItem')
  const itemType = editor.isActive('taskItem') ? 'taskItem' : 'listItem'
  const inTable = editor.isActive('table')
  const plainStyle = style !== 'code'
  // Each run of text steps from its own size, so the buttons are off only when no run can step
  // (everything is at the end of the list, or is code).
  const canSmaller = canStepFontSize(editor, -1)
  const canLarger = canStepFontSize(editor, 1)

  return (
    <div
      className="toolbar"
      role="toolbar"
      aria-label="Formatting"
      // A click on a disabled button, or the gap between buttons, would otherwise blur the note.
      // Popovers render in a portal but their events bubble here, so their text fields are left alone.
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('input, textarea, select')) e.preventDefault()
      }}
    >
      <div className="toolbar-inner">
        <Tool label={`Undo (${MOD}Z)`} disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
          <Undo2 size={ICON} />
        </Tool>
        <Tool label={`Redo (${SHIFT}${MOD}Z)`} disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
          <Redo2 size={ICON} />
        </Tool>

        <Sep />

        <Dropdown
          button={({ ref, open, toggle }) => (
            <Tool label="Text style" className="is-select w-style" buttonRef={ref} expanded={open} onClick={toggle}>
              <span className="tool-text">{STYLES.find((s) => s.id === style)?.label}</span>
              <ChevronDown size={14} />
            </Tool>
          )}
        >
          {(close) =>
            STYLES.map((s) => (
              <MenuItem
                key={s.id}
                label={<span className={`style-preview is-${s.id}`}>{s.label}</span>}
                checked={s.id === style}
                onSelect={() => {
                  applyStyle(editor, s.id)
                  close()
                }}
              />
            ))
          }
        </Dropdown>

        <Dropdown
          button={({ ref, open, toggle }) => (
            <Tool
              label="Font"
              className="is-select w-font"
              buttonRef={ref}
              expanded={open}
              disabled={!plainStyle}
              onClick={toggle}
            >
              <span className="tool-text">{font.label}</span>
              <ChevronDown size={14} />
            </Tool>
          )}
        >
          {(close) =>
            FONTS.map((f) => (
              <MenuItem
                key={f.label}
                label={<span style={{ fontFamily: f.css ?? undefined }}>{f.label}</span>}
                checked={f === font}
                onSelect={() => {
                  if (f.css) editor.chain().focus().setFontFamily(f.css).run()
                  else editor.chain().focus().unsetFontFamily().run()
                  close()
                }}
              />
            ))
          }
        </Dropdown>

        <Tool label="Decrease font size" disabled={!canSmaller} onClick={() => stepFontSize(editor, -1)}>
          <Minus size={ICON} />
        </Tool>
        <Dropdown
          className="size-pop"
          button={({ ref, open, toggle }) => (
            <Tool
              label="Font size"
              className="is-select w-size"
              buttonRef={ref}
              expanded={open}
              disabled={!plainStyle}
              onClick={toggle}
            >
              <span className="tool-text">{size ?? (style === 'paragraph' || style === 'quote' ? DEFAULT_FONT_SIZE : '–')}</span>
              <ChevronDown size={14} />
            </Tool>
          )}
        >
          {(close) => (
            <SizeMenu
              current={size ?? (style === 'paragraph' || style === 'quote' ? DEFAULT_FONT_SIZE : null)}
              onPick={(next) => {
                editor.chain().focus().setFontSize(`${next}pt`).run()
                close()
              }}
            />
          )}
        </Dropdown>
        <Tool label="Increase font size" disabled={!canLarger} onClick={() => stepFontSize(editor, 1)}>
          <Plus size={ICON} />
        </Tool>

        <Sep />

        <Tool
          label={`Bold (${MOD}B)`}
          active={editor.isActive('bold')}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={ICON} />
        </Tool>
        <Tool
          label={`Italic (${MOD}I)`}
          active={editor.isActive('italic')}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={ICON} />
        </Tool>
        <Tool
          label={`Underline (${MOD}U)`}
          active={editor.isActive('underline')}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
        >
          <Underline size={ICON} />
        </Tool>

        <Dropdown
          button={({ ref, open, toggle }) => (
            <Tool label="Text colour" buttonRef={ref} expanded={open} onClick={toggle}>
              <span className="ink-icon">
                <Baseline size={ICON} />
                <span className="ink-bar" style={{ background: textStyle.color ?? 'currentColor' }} />
              </span>
            </Tool>
          )}
          className="color-pop"
        >
          {(close) => (
            <ColorPanel
              presets={TEXT_COLORS}
              columns={8}
              value={textStyle.color ?? null}
              noneLabel="Default colour"
              recentKey="folio.colors.text"
              onPick={(value) => {
                if (value) editor.chain().focus().setColor(value).run()
                else editor.chain().focus().unsetColor().run()
                close()
              }}
            />
          )}
        </Dropdown>

        <Dropdown
          button={({ ref, open, toggle }) => (
            <Tool label={`Highlight (${SHIFT}${MOD}H)`} active={highlight != null} buttonRef={ref} expanded={open} onClick={toggle}>
              <span className="ink-icon">
                <Highlighter size={ICON} />
                <span className="ink-bar" style={{ background: highlight ?? HIGHLIGHT_COLORS[0].value }} />
              </span>
            </Tool>
          )}
          className="color-pop"
        >
          {(close) => (
            <ColorPanel
              presets={HIGHLIGHT_COLORS}
              columns={8}
              value={highlight}
              noneLabel="No highlight"
              recentKey="folio.colors.highlight"
              onPick={(value) => {
                if (value) editor.chain().focus().setHighlight({ color: value }).run()
                else editor.chain().focus().unsetHighlight().run()
                close()
              }}
            />
          )}
        </Dropdown>

        <Tool label={`Key fact (${SHIFT}${MOD}K)`} active={keyFact} onClick={() => editor.chain().focus().toggleKeyFact().run()}>
          <Bookmark size={ICON} />
        </Tool>

        <Dropdown
          button={({ ref, open, toggle }) => (
            <Tool label="More formatting" buttonRef={ref} expanded={open} onClick={toggle}>
              <Type size={ICON} />
              <ChevronDown size={13} />
            </Tool>
          )}
        >
          {(close) => {
            const run = (fn: () => void) => () => {
              fn()
              close()
            }
            return (
              <>
                <MenuItem
                  icon={<Strikethrough size={16} />}
                  label="Strikethrough"
                  checked={editor.isActive('strike')}
                  onSelect={run(() => editor.chain().focus().toggleStrike().run())}
                />
                <MenuItem
                  icon={<Superscript size={16} />}
                  label="Superscript"
                  checked={editor.isActive('superscript')}
                  onSelect={run(() => editor.chain().focus().unsetSubscript().toggleSuperscript().run())}
                />
                <MenuItem
                  icon={<Subscript size={16} />}
                  label="Subscript"
                  checked={editor.isActive('subscript')}
                  onSelect={run(() => editor.chain().focus().unsetSuperscript().toggleSubscript().run())}
                />
                <MenuItem
                  icon={<Code size={16} />}
                  label="Inline code"
                  checked={editor.isActive('code')}
                  onSelect={run(() => editor.chain().focus().toggleCode().run())}
                />
                <MenuDivider />
                <MenuItem
                  icon={<RemoveFormatting size={16} />}
                  label="Clear formatting"
                  onSelect={run(() => editor.chain().focus().unsetAllMarks().run())}
                />
              </>
            )
          }}
        </Dropdown>

        <Sep />

        <Dropdown
          button={({ ref, open, toggle }) => (
            <Tool
              label={titleAlign ? 'Align the title' : image ? 'Align the picture' : 'Alignment'}
              buttonRef={ref}
              expanded={open}
              disabled={!titleAlign && !plainStyle}
              onClick={toggle}
            >
              <AlignIcon size={ICON} />
              <ChevronDown size={13} />
            </Tool>
          )}
        >
          {(close) =>
            ALIGNMENTS.filter((a) => (!titleAlign && !image) || a.id !== 'justify').map((a) => (
              <MenuItem
                key={a.id}
                icon={<a.icon size={16} />}
                label={a.label}
                checked={a === align}
                onSelect={() => {
                  if (a.id === 'justify') editor.chain().focus().setTextAlign(a.id).run()
                  else if (titleAlign) onAlignTitle(a.id)
                  else if (image) editor.commands.updateAttributes('image', { align: a.id === 'left' ? null : a.id })
                  else editor.chain().focus().setTextAlign(a.id).run()
                  close()
                }}
              />
            ))
          }
        </Dropdown>

        <Tool
          label={`Bulleted list (${SHIFT}${MOD}8)`}
          active={editor.isActive('bulletList')}
          onClick={() => editor.chain().focus().toggleListKeepingLine('bulletList').run()}
        >
          <List size={ICON} />
        </Tool>
        <Tool
          label={`Numbered list (${SHIFT}${MOD}7)`}
          active={editor.isActive('orderedList')}
          onClick={() => editor.chain().focus().toggleListKeepingLine('orderedList').run()}
        >
          <ListOrdered size={ICON} />
        </Tool>
        <Tool
          label={`Checklist (${SHIFT}${MOD}9)`}
          active={editor.isActive('taskList')}
          onClick={() => editor.chain().focus().toggleListKeepingLine('taskList').run()}
        >
          <ListTodo size={ICON} />
        </Tool>
        <Tool
          label="Indent less (Shift+Tab)"
          disabled={!inList || !editor.can().liftListItem(itemType)}
          onClick={() => editor.chain().focus().liftListItem(itemType).run()}
        >
          <ListIndentDecrease size={ICON} />
        </Tool>
        <Tool
          label="Indent more (Tab)"
          disabled={!inList || !editor.can().sinkListItem(itemType)}
          onClick={() => editor.chain().focus().sinkListItem(itemType).run()}
        >
          <ListIndentIncrease size={ICON} />
        </Tool>

        <Sep />

        <LinkTool editor={editor} />
        <Dropdown
          button={({ ref, open, toggle }) => (
            <Tool label="Insert" buttonRef={ref} expanded={open} onClick={toggle}>
              <Plus size={ICON} />
              <ChevronDown size={13} />
            </Tool>
          )}
        >
          {(close) => {
            const run = (fn: () => void) => () => {
              close()
              fn()
            }
            return (
              <>
                <MenuItem icon={<ImageIcon size={16} />} label="Picture…" onSelect={run(onInsertImage)} />
                <MenuItem icon={<FileText size={16} />} label="PDF or slides…" onSelect={run(onInsertPdf)} />
                <MenuItem
                  icon={<TableIcon size={16} />}
                  label="Table"
                  disabled={inTable}
                  onSelect={run(() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
                />
                <MenuItem
                  icon={<Sigma size={16} />}
                  label="Equation"
                  hint={`${SHIFT}${MOD}M`}
                  onSelect={run(() => editor.chain().focus().insertMath().run())}
                />
                <MenuItem
                  icon={<Minus size={16} />}
                  label="Divider line"
                  onSelect={run(() => editor.chain().focus().setHorizontalRule().run())}
                />
              </>
            )
          }}
        </Dropdown>

        {/* Only there while the caret is in a table. */}
        {inTable && (
          <Dropdown
            button={({ ref, open, toggle }) => (
              <Tool label="Table" active buttonRef={ref} expanded={open} onClick={toggle}>
                <TableIcon size={ICON} />
                <ChevronDown size={13} />
              </Tool>
            )}
          >
            {(close) => {
              const item = (label: string, fn: () => void, danger = false) => (
                <MenuItem
                  key={label}
                  label={label}
                  danger={danger}
                  onSelect={() => {
                    fn()
                    close()
                  }}
                />
              )
              return (
                <>
                  {item('Add row above', () => editor.chain().focus().addRowBefore().run())}
                  {item('Add row below', () => editor.chain().focus().addRowAfter().run())}
                  {item('Add column left', () => editor.chain().focus().addColumnBefore().run())}
                  {item('Add column right', () => editor.chain().focus().addColumnAfter().run())}
                  <MenuDivider />
                  {item('Toggle header row', () => editor.chain().focus().toggleHeaderRow().run())}
                  <MenuDivider />
                  {item('Delete row', () => editor.chain().focus().deleteRow().run())}
                  {item('Delete column', () => editor.chain().focus().deleteColumn().run())}
                  {item('Delete table', () => editor.chain().focus().deleteTable().run(), true)}
                </>
              )
            }}
          </Dropdown>
        )}

        <Sep />

        <Tool label="Draw or write by hand" className="is-draw" onClick={onDraw}>
          <Pen size={ICON} />
          <span className="tool-text">Draw</span>
        </Tool>
      </div>
    </div>
  )
}
