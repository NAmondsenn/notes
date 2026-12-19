import { Extension, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { joinTextblockBackward } from '@tiptap/pm/commands'
import { NodeSelection, TextSelection, type SelectionRange } from '@tiptap/pm/state'
import { canSplit } from '@tiptap/pm/transform'
import StarterKit from '@tiptap/starter-kit'
import { Placeholder } from '@tiptap/extensions'
import TextAlign from '@tiptap/extension-text-align'
import Highlight from '@tiptap/extension-highlight'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table'
import Image from '@tiptap/extension-image'
import { TextStyle, Color, FontFamily } from '@tiptap/extension-text-style'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import { Anchors, NoteDocument } from '../ink/extension'
import { isDark } from '../lib/color'
import { Find } from './find'
import { KeyFact } from './keyFacts'
import { MathBlock, MathInline } from './math'
import { Pagination } from './paginationPlugin'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    fontSize: {
      setFontSize: (size: string) => ReturnType
      unsetFontSize: () => ReturnType
    }
  }
}

/** Font size as an attribute of the shared text-style mark, e.g. "14pt". */
const FontSize = Extension.create({
  name: 'fontSize',

  addGlobalAttributes() {
    return [
      {
        types: ['textStyle'],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (el) => el.style.fontSize || null,
            renderHTML: (attrs) => (attrs.fontSize ? { style: `font-size: ${attrs.fontSize}` } : {}),
          },
        },
      },
    ]
  },

  addCommands() {
    return {
      setFontSize:
        (size) =>
        ({ chain }) =>
          chain().setMark('textStyle', { fontSize: size }).run(),
      unsetFontSize:
        () =>
        ({ chain }) =>
          chain().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run(),
    }
  },
})

/** Tab types a tab in ordinary text. Lists and tables keep their own Tab behaviour. */
const TabKey = Extension.create({
  name: 'tabKey',
  priority: 10,

  addKeyboardShortcuts() {
    const inStructure = () =>
      this.editor.isActive('listItem') || this.editor.isActive('taskItem') || this.editor.isActive('table')
    return {
      Tab: () => {
        if (inStructure()) return true
        return this.editor.commands.insertContent('\t')
      },
      'Shift-Tab': () => inStructure(),
    }
  },
})

/** Images with an optional width (set by dragging a corner) and a place across the page. */
const NoteImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => (el as HTMLElement).style.width || null,
        renderHTML: (attrs) => (attrs.width ? { style: `width: ${attrs.width}` } : {}),
      },
      /** 'center' or 'right'; on the left when not set. */
      align: {
        default: null,
        parseHTML: (el) => {
          const value = el.getAttribute('data-align')
          return value === 'center' || value === 'right' ? value : null
        },
        renderHTML: (attrs) => (attrs.align ? { 'data-align': attrs.align } : {}),
      },
      /** Picked out for the Key facts page (see keyFacts.ts). */
      keyFact: {
        default: null,
        // The group id of the marking, or `true` for a picture marked before groups.
        parseHTML: (el) => (el.hasAttribute('data-key-fact') ? el.getAttribute('data-key-fact') || true : null),
        renderHTML: (attrs) => (attrs.keyFact ? { 'data-key-fact': typeof attrs.keyFact === 'string' ? attrs.keyFact : '' } : {}),
      },
    }
  },
})

/** The picture that is selected as a whole, if one is. */
export function selectedImage(editor: Editor): { align: 'left' | 'center' | 'right' } | null {
  const { selection } = editor.state
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') return null
  const align = selection.node.attrs.align as string | null
  return { align: align === 'center' || align === 'right' ? align : 'left' }
}

/**
 * Puts a picture in at the caret, or at `pos` for a drop, and leaves the caret on a line under it.
 * Left selected, the picture would be replaced by the first key typed. A picture put on an empty
 * line goes above that line rather than taking its place, so there is always somewhere to type.
 */
export function insertPicture(editor: Editor, src: string, pos?: number): boolean {
  const { state } = editor
  const image = state.schema.nodes.image
  const $at = pos == null ? state.selection.$from : state.doc.resolve(pos)
  const blankLine =
    (pos != null || state.selection.empty) &&
    $at.parent.type.name === 'paragraph' &&
    $at.parent.content.size === 0 &&
    $at.node(-1).canReplaceWith($at.index(-1), $at.index(-1), image)
  if (blankLine) {
    const before = $at.before()
    return editor
      .chain()
      .focus()
      .insertContentAt(before, { type: 'image', attrs: { src } }, { updateSelection: false })
      .setTextSelection(before + 2)
      .run()
  }
  return editor
    .chain()
    .focus()
    .insertContentAt(pos ?? { from: state.selection.from, to: state.selection.to }, { type: 'image', attrs: { src } })
    .command(({ tr }) => {
      const { selection } = tr
      if (!(selection instanceof NodeSelection) || selection.node.type !== image) return true
      // Onto the start of the line after the picture, or a new line when nothing typeable follows.
      const $after = tr.doc.resolve(selection.to)
      if (!$after.nodeAfter?.isTextblock) {
        const paragraph = tr.doc.type.schema.nodes.paragraph
        if (!$after.parent.canReplaceWith($after.index(), $after.index(), paragraph)) return true
        tr.insert(selection.to, paragraph.create())
      }
      tr.setSelection(TextSelection.create(tr.doc, selection.to + 1))
      return true
    })
    .run()
}

/** Font sizes are kept to one decimal place, within what is sensible on a page. */
export function cleanFontSize(value: number | string): number | null {
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'))
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.min(400, Math.max(1, Math.round(n * 10) / 10))
}

/** Highlights in any colour. On a dark highlight the text turns light so it stays readable. */
const NoteHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-color') || el.style.backgroundColor || null,
        renderHTML: (attrs) => {
          if (!attrs.color) return {}
          const ink = isDark(attrs.color as string) ? '; --mark-ink: #ffffff' : ''
          return { 'data-color': attrs.color, style: `background-color: ${attrs.color}; color: inherit${ink}` }
        },
      },
    }
  },
})

/** The three kinds of list, by list node name: its item and its toggle. */
const LISTS = {
  bulletList: { item: 'listItem', toggle: 'toggleBulletList' },
  orderedList: { item: 'listItem', toggle: 'toggleOrderedList' },
  taskList: { item: 'taskItem', toggle: 'toggleTaskList' },
} as const
type ListName = keyof typeof LISTS

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    listLeave: {
      /** The list button: a plain line under a bullet gets its own bullet; anywhere else the ordinary toggle. */
      toggleListKeepingLine: (list: ListName) => ReturnType
    }
  }
}

/**
 * Leaving a list, as in Google Docs: Backspace at the start of a bullet takes the bullet off; at the start of a line after a list it joins the line onto the last bullet
 * (or removes it when empty) rather than pulling it in as a new bullet, and a list button on a plain line under a
 * bullet gives that line its own bullet rather than lifting the whole item.
 */
const ListLeave = Extension.create({
  name: 'listLeave',
  priority: 150,

  addCommands() {
    return {
      toggleListKeepingLine:
        (list) =>
        ({ state, tr, dispatch, commands }) => {
          const { $from, $to } = state.selection
          const { item, toggle } = LISTS[list]
          // The lines must sit directly in one list item of this list, all below the item's first line.
          const d = $from.depth - 1
          if (d > 0 && $from.parent.isTextblock && $to.parent.isTextblock && $from.node(d) === $to.node(d) && $from.start(d) === $to.start(d)) {
            const itemNode = $from.node(d)
            if (itemNode.type.name === item && $from.node(d - 1).type.name === list && $from.index(d) > 0) {
              const lines: number[] = []
              let direct = true
              state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
                if (node.isTextblock) {
                  if (state.doc.resolve(pos).parent !== itemNode) direct = false
                  else lines.push(pos)
                }
                return !node.isTextblock
              })
              const attrs = item === 'taskItem' ? { ...itemNode.attrs, checked: false } : itemNode.attrs
              const types = [{ type: itemNode.type, attrs }]
              // Each split starts a new item, which must be able to start with that line (a heading or code block cannot).
              if (direct && lines.length && lines.every((pos) => canSplit(state.doc, pos, 1, types))) {
                if (dispatch) {
                  // From the last line up, so the places of the earlier ones hold.
                  for (const pos of [...lines].reverse()) tr.split(pos, 1, types)
                  dispatch(tr.scrollIntoView())
                }
                return true
              }
            }
          }
          return commands[toggle]()
        },
    }
  },

  addKeyboardShortcuts() {
    const press = (list: ListName) => () => this.editor.commands.toggleListKeepingLine(list)
    return {
      'Mod-Shift-8': press('bulletList'),
      'Mod-Shift-7': press('orderedList'),
      'Mod-Shift-9': press('taskList'),
      Backspace: () => {
        // Typing "## " under a list and then Backspace gives the characters back first.
        if (this.editor.commands.undoInputRule()) return true
        const { state, view } = this.editor
        const { selection, doc } = state
        const { $from } = selection
        // At the very start of a bullet's (or numbered or checklist item's) first line: the bullet comes off, as in
        // Google Docs. A sub-bullet moves out one level. Before, the line slipped into the item above and looked plain,
        // but Enter there made a new bullet.
        if (selection.empty && $from.parentOffset === 0 && $from.depth >= 2 && $from.index($from.depth - 1) === 0) {
          const item = $from.node($from.depth - 1).type.name
          if (item === 'listItem' || item === 'taskItem') return this.editor.commands.liftListItem(item)
        }
        // A top-level line, with a list straight above it.
        if (!selection.empty || $from.depth !== 1 || $from.parentOffset !== 0) return false
        if (!['paragraph', 'heading'].includes($from.parent.type.name)) return false
        const index = $from.index(0)
        if (index === 0 || !(doc.child(index - 1).type.name in LISTS)) return false
        // Follow the list down to the last thing in it: a line of text, or a picture or table.
        let last: PMNode = doc.child(index - 1)
        let lastPos = $from.before() - last.nodeSize
        while (last.lastChild && !last.isTextblock && last.type.name !== 'table') {
          lastPos += 1 + last.content.size - last.lastChild.nodeSize
          last = last.lastChild
        }
        const empty = $from.parent.content.size === 0
        if (!last.isTextblock || last.type.spec.code) {
          // Never pull the line into the list. A picture or table is selected (a second Backspace deletes it); a
          // code block gets the caret at the end of its text, as a selected block would show nothing.
          const tr = empty ? state.tr.delete($from.before(), $from.after()) : state.tr
          tr.setSelection(
            last.isTextblock ? TextSelection.create(tr.doc, lastPos + last.nodeSize - 1) : NodeSelection.create(tr.doc, lastPos),
          )
          view.dispatch(tr.scrollIntoView())
          return true
        }
        if (!empty) return joinTextblockBackward(state, view.dispatch)
        const tr = state.tr.delete($from.before(), $from.after())
        tr.setSelection(TextSelection.near(tr.doc.resolve($from.before() - 1), -1))
        view.dispatch(tr.scrollIntoView())
        return true
      },
    }
  },
})

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)

/** Shortcuts beyond the editor's own: text size, clearing formatting, and Ctrl as well as ⌘ on a Mac. */
const Shortcuts = Extension.create({
  name: 'shortcuts',
  // Ahead of the text-alignment keys, so a selected picture gets them first.
  priority: 150,

  addKeyboardShortcuts() {
    const resize = (step: 1 | -1) => () => {
      stepFontSize(this.editor, step)
      return true
    }
    // With a picture selected, the alignment shortcuts move the picture.
    const alignImage = (align: 'center' | 'right' | null) => () =>
      selectedImage(this.editor) != null && this.editor.commands.updateAttributes('image', { align })
    const keys: Record<string, () => boolean> = {
      'Mod-Shift-.': resize(1),
      'Mod->': resize(1),
      'Mod-Shift-,': resize(-1),
      'Mod-<': resize(-1),
      'Mod-\\': () => this.editor.commands.unsetAllMarks(),
      'Mod-Shift-l': alignImage(null),
      'Mod-Shift-e': alignImage('center'),
      'Mod-Shift-r': alignImage('right'),
    }
    if (IS_MAC) {
      // People coming from Windows reach for Ctrl; let it work alongside ⌘.
      keys['Ctrl-b'] = () => this.editor.commands.toggleBold()
      keys['Ctrl-i'] = () => this.editor.commands.toggleItalic()
      keys['Ctrl-u'] = () => this.editor.commands.toggleUnderline()
    }
    return keys
  },
})

export const extensions = [
  NoteDocument,
  Anchors,
  Pagination,
  StarterKit.configure({
    document: false,
    heading: { levels: [1, 2, 3] },
    link: {
      openOnClick: false,
      autolink: true,
      HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
      // Tiptap 3 stopped linking bare addresses such as 192.168.0.1 and localhost; keep linking them as before.
      shouldAutoLink: (url) => !!url,
    },
    // Tiptap 3 added these; each changes how editing behaves, and a trailing paragraph would change every saved note.
    listKeymap: false,
    trailingNode: false,
    codeBlock: { exitOnArrowUp: false },
  }),
  Placeholder.configure({ placeholder: 'Start writing…' }),
  TextAlign.configure({ types: ['heading', 'paragraph'] }),
  NoteHighlight.configure({ multicolor: true }),
  KeyFact,
  TaskList,
  TaskItem.configure({ nested: true }),
  // Tiptap 3 wraps every table in a div of its own; pages view splits tables by rows and needs the table itself.
  Table.configure({ resizable: false, View: null }),
  TableRow,
  TableHeader,
  TableCell,
  NoteImage.configure({ allowBase64: true }),
  // Tiptap 3 merges nested spans in pasted text by default; keep reading them as before.
  TextStyle.configure({ mergeNestedSpanStyles: false }),
  Color,
  FontFamily,
  FontSize,
  Subscript,
  Superscript,
  TabKey,
  ListLeave,
  Shortcuts,
  Find,
  MathInline,
  MathBlock,
]

export interface FontOption {
  label: string
  /** CSS font stack; null means the document default. */
  css: string | null
  /** Font name written into exported Word files. */
  word: string
}

export const FONTS: FontOption[] = [
  { label: 'Default', css: null, word: 'Calibri' },
  { label: 'Inter', css: 'Inter, system-ui, sans-serif', word: 'Inter' },
  { label: 'Nunito', css: 'Nunito, system-ui, sans-serif', word: 'Nunito' },
  { label: 'Atkinson Hyperlegible', css: '"Atkinson Hyperlegible", system-ui, sans-serif', word: 'Atkinson Hyperlegible' },
  { label: 'Arial', css: 'Arial, Helvetica, sans-serif', word: 'Arial' },
  { label: 'Georgia', css: 'Georgia, "Iowan Old Style", "Times New Roman", serif', word: 'Georgia' },
  { label: 'Lora', css: 'Lora, Georgia, serif', word: 'Lora' },
  { label: 'Times New Roman', css: '"Times New Roman", Times, serif', word: 'Times New Roman' },
  { label: 'Caveat (handwriting)', css: 'Caveat, "Bradley Hand", cursive', word: 'Caveat' },
  { label: 'JetBrains Mono', css: '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace', word: 'JetBrains Mono' },
  { label: 'Mono', css: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', word: 'Courier New' },
]

/** The sizes offered in the menu; any other size, to one decimal place, can be typed in. */
export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72]
export const DEFAULT_FONT_SIZE = 12

/** Heading sizes in pt. Must match `.doc h1`, `h2` and `h3` in styles.css. */
export const HEADING_FONT_SIZES: Record<number, number> = { 1: 20, 2: 16, 3: 13 }

/**
 * A font size value in pt: pt as given, px at 0.75 pt each (to one decimal place). Anything else
 * pasted in, such as em, rem, % or a keyword, has no fixed size here and gives null.
 */
export function parseFontPt(value: unknown): number | null {
  const m = typeof value === 'string' ? /^(\d+(?:\.\d+)?|\.\d+)(pt|px)$/.exec(value.trim().toLowerCase()) : null
  if (!m) return null
  const pt = m[2] === 'px' ? Math.round(Number(m[1]) * 0.75 * 10) / 10 : Number(m[1])
  return pt > 0 ? pt : null
}

/** The size at the caret: an explicit size on the text, else its heading's own size, else the default. */
export function currentFontSize(editor: Editor): number {
  const now = parseFontPt(editor.getAttributes('textStyle').fontSize)
  if (now != null) return now
  for (const [level, size] of Object.entries(HEADING_FONT_SIZES)) {
    if (editor.isActive('heading', { level: Number(level) })) return size
  }
  return DEFAULT_FONT_SIZE
}

/** The next size in the list in a direction, or null at either end. A size between two (13) steps to the nearer list size that way. */
export function nextFontSize(current: number, step: 1 | -1): number | null {
  const next =
    step > 0 ? FONT_SIZES.find((size) => size > current) : [...FONT_SIZES].reverse().find((size) => size < current)
  return next ?? null
}

/** A stretch of one run of text that takes a new text-style mark (the old one's other attributes kept). */
export interface FontStep {
  from: number
  to: number
  attrs: Record<string, unknown>
}

/**
 * The runs of text in the ranges that can step, each from its own size as Word does: its own
 * size, else its heading's, else the default. So a step up never shrinks anything and a step down
 * never grows anything. A run already at the end of the list, a size in a unit other than pt or
 * px, and code, stay as they are.
 */
export function fontSteps(doc: PMNode, ranges: readonly { $from: { pos: number }; $to: { pos: number } }[], step: 1 | -1): FontStep[] {
  const steps: FontStep[] = []
  for (const range of ranges) {
    const [start, end] = [range.$from.pos, range.$to.pos]
    doc.nodesBetween(start, end, (node, pos, parent) => {
      if (!node.isText || parent?.type.name === 'codeBlock' || node.marks.some((m) => m.type.name === 'code')) return
      const own = node.marks.find((m) => m.type.name === 'textStyle')
      const value = own?.attrs.fontSize as string | null | undefined
      const set = parseFontPt(value)
      // A size that is set but not understood (2em) stays exactly as it is.
      if (value && set == null) return
      const heading = parent?.type.name === 'heading' ? HEADING_FONT_SIZES[parent.attrs.level as number] : undefined
      const next = nextFontSize(set ?? heading ?? DEFAULT_FONT_SIZE, step)
      if (next == null) return
      steps.push({ from: Math.max(pos, start), to: Math.min(pos + node.nodeSize, end), attrs: { ...own?.attrs, fontSize: `${next}pt` } })
    })
  }
  return steps
}

/** The caret is in code, where sizes are left alone. */
function caretInCode(editor: Editor): boolean {
  const { $from } = editor.state.selection
  return $from.parent.type.name === 'codeBlock' || $from.marks().some((m) => m.type.name === 'code')
}

/** Whether `stepFontSize` would change anything: for a range, whether any run of text can step. */
export function canStepFontSize(editor: Editor, step: 1 | -1): boolean {
  const { selection } = editor.state
  if (selection.empty) return !caretInCode(editor) && nextFontSize(currentFontSize(editor), step) != null
  return fontSteps(editor.state.doc, selection.ranges as readonly SelectionRange[], step).length > 0
}

/**
 * One step up or down the size list. A caret sets the size for what is typed next. A range steps
 * every run of text from its own size, in one transaction so a single undo reverts it.
 */
export function stepFontSize(editor: Editor, step: 1 | -1): boolean {
  if (!canStepFontSize(editor, step)) return false
  const { selection } = editor.state
  if (selection.empty) {
    return editor.chain().focus().setFontSize(`${nextFontSize(currentFontSize(editor), step)}pt`).run()
  }
  return editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const textStyle = state.schema.marks.textStyle
      for (const { from, to, attrs } of fontSteps(tr.doc, tr.selection.ranges as readonly SelectionRange[], step)) {
        tr.addMark(from, to, textStyle.create(attrs))
      }
      return true
    })
    .run()
}

/** Text colours: a row of greys, then eight hues in a strong, a deep and a pale shade. */
export const TEXT_COLORS = [
  { label: 'Black', value: '#1d1d1b' },
  { label: 'Dark grey', value: '#4a4945' },
  { label: 'Grey', value: '#7a7a75' },
  { label: 'Light grey', value: '#a9a8a2' },
  { label: 'Silver', value: '#d2d1cb' },
  { label: 'White', value: '#ffffff' },
  { label: 'Brown', value: '#8a5a2b' },
  { label: 'Tan', value: '#b98b5a' },

  { label: 'Red', value: '#d9342b' },
  { label: 'Orange', value: '#d9730d' },
  { label: 'Amber', value: '#c99700' },
  { label: 'Green', value: '#1f8f4e' },
  { label: 'Teal', value: '#0e8aa8' },
  { label: 'Blue', value: '#2f6fdf' },
  { label: 'Purple', value: '#7c4ddb' },
  { label: 'Pink', value: '#cf3f8f' },

  { label: 'Deep red', value: '#99231b' },
  { label: 'Deep orange', value: '#9a4d06' },
  { label: 'Deep amber', value: '#8a6800' },
  { label: 'Deep green', value: '#126338' },
  { label: 'Deep teal', value: '#085f75' },
  { label: 'Deep blue', value: '#1c4aa6' },
  { label: 'Deep purple', value: '#55309f' },
  { label: 'Deep pink', value: '#932560' },

  { label: 'Pale red', value: '#f08f88' },
  { label: 'Pale orange', value: '#f2ae6b' },
  { label: 'Pale amber', value: '#e6c860' },
  { label: 'Pale green', value: '#7fcf9d' },
  { label: 'Pale teal', value: '#6cc7dd' },
  { label: 'Pale blue', value: '#8fb4f5' },
  { label: 'Pale purple', value: '#b79cf0' },
  { label: 'Pale pink', value: '#ec96c4' },
]

/** Highlights: a soft row for long passages and a bright row that stands out. */
export const HIGHLIGHT_COLORS = [
  { label: 'Yellow', value: '#fff3a3' },
  { label: 'Green', value: '#c9f2d0' },
  { label: 'Blue', value: '#cfe4ff' },
  { label: 'Pink', value: '#ffd6e7' },
  { label: 'Orange', value: '#ffdcb8' },
  { label: 'Purple', value: '#e4d7ff' },
  { label: 'Teal', value: '#c4f0ee' },
  { label: 'Grey', value: '#e4e3de' },

  { label: 'Bright yellow', value: '#ffe433' },
  { label: 'Bright green', value: '#8fe38a' },
  { label: 'Bright blue', value: '#7cc4ff' },
  { label: 'Bright pink', value: '#ff8fc7' },
  { label: 'Bright orange', value: '#ffab57' },
  { label: 'Bright purple', value: '#b596ff' },
  { label: 'Bright teal', value: '#5fdcd3' },
  { label: 'Red', value: '#ff8a80' },
]
