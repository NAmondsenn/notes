import { Mark, mergeAttributes, type Editor, type JSONContent } from '@tiptap/core'
import type { Node as PMNode, MarkType, ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    keyFact: {
      /** Marks the selected text and pictures as key facts, or unmarks them if they all are already. */
      toggleKeyFact: () => ReturnType
    }
  }
}

/** The marks a key fact keeps when it is shown on the Key facts page. */
const SHOWN_MARKS = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'subscript', 'superscript'])

/** A colour that is safe to put in a style: a hex, rgb/hsl numbers, a name, or a theme variable; never a url or expression. */
export function safeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v
  if (/^(rgb|hsl)a?\([0-9\s.,%/-]+\)$/i.test(v)) return v
  if (/^[a-z]{3,24}$/i.test(v)) return v
  if (/^var\(--[a-z0-9-]+\)$/i.test(v)) return v
  return null
}

/** A font family list that is safe to put in a style. */
export function safeFont(value: unknown): string | null {
  return typeof value === 'string' && /^[\w\s,'"-]{1,120}$/.test(value) ? value.trim() : null
}

const ALIGNS = new Set(['center', 'right', 'justify'])

/**
 * One key fact: everything marked together, kept as ProseMirror JSON so the Key facts page can
 * show it the way it looks in the note. `from` and `to` span it in the note.
 */
export interface KeyFactItem {
  from: number
  to: number
  heading: string | null
  /** The fact is one picture and nothing else, wherever it sits (under a bullet, in a quote): it is selected as a picture. */
  picture: boolean
  content: JSONContent[]
}

/**
 * Key terms and facts picked out for revision. Text carries this mark; a picture has the
 * `keyFact` attribute instead (see NoteImage), because a mark can't sit on a picture.
 */
export const KeyFact = Mark.create({
  name: 'keyFact',
  // Typing on from the end of a key fact doesn't make the new words part of it.
  inclusive: false,
  // Outside the other marks, so one fact stays one stretch across bold, links and colour.
  priority: 1100,

  addAttributes() {
    return {
      /** Which marking made this: touching stretches with different ids are different facts. Null on marks made before groups. */
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-key-fact') || null,
        renderHTML: (attrs) => ({ 'data-key-fact': attrs.id ?? '' }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-key-fact]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'key-fact' }), 0]
  },

  addCommands() {
    return {
      toggleKeyFact:
        () =>
        ({ state, tr, dispatch }) =>
          toggleKeyFact(state, tr, this.type, dispatch != null),
    }
  },

  addKeyboardShortcuts() {
    return { 'Mod-Shift-k': () => this.editor.commands.toggleKeyFact() }
  },

  addProseMirrorPlugins() {
    return [pickedPictures]
  },
})

/**
 * A fact made only of pictures can't be one selection (a node selection holds one picture), so
 * the first is selected and every picture in the fact is drawn as selected until the next change.
 */
const picked = new PluginKey<DecorationSet>('keyFactPicked')
const pickedPictures = new Plugin<DecorationSet>({
  key: picked,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, set, _old, state) {
      const range = tr.getMeta(picked) as { from: number; to: number } | undefined
      if (range) {
        const marks: Decoration[] = []
        tr.doc.nodesBetween(range.from, range.to, (node, pos) => {
          if (node.type.name === 'image') marks.push(Decoration.node(pos, pos + node.nodeSize, { class: 'kf-picked' }))
        })
        return DecorationSet.create(tr.doc, marks)
      }
      if (set === DecorationSet.empty) return set
      // Its own class, as ProseMirror takes ProseMirror-selectednode off the picture it last selected.
      // Kept while the first picture stays selected (focus and the like set the same selection again).
      const sel = tr.selection
      const same = !tr.docChanged && sel instanceof NodeSelection && sel.eq(state.selection)
      return same ? set : DecorationSet.empty
    },
  },
  props: {
    decorations: (state) => picked.getState(state),
  },
})

/** Where the first picture is in a stretch with no text in it, or -1 if it has text. */
function picturesOnly(doc: PMNode, from: number, to: number): number {
  let first = -1
  let text = false
  doc.nodesBetween(from, to, (node, pos) => {
    if (text) return false
    if (node.isText && node.text?.trim()) text = true
    else if (node.type.name === 'image' && first < 0) first = pos
    return !text
  })
  return text ? -1 : first
}

/** A fresh group id for one marking action. */
function newGroupId(): string {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID()
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

/** The group a marked picture belongs to: its id, or null for one marked before groups (where it was `true`). */
export const pictureGroup = (keyFact: unknown): string | null => (typeof keyFact === 'string' && keyFact ? keyFact : null)

/** The group of a mark on text. */
const markGroup = (marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[]): string | null => {
  const m = marks.find((x) => x.type.name === 'keyFact')
  return typeof m?.attrs.id === 'string' && m.attrs.id ? m.attrs.id : null
}

function toggleKeyFact(state: EditorState, tr: Transaction, type: MarkType, apply: boolean): boolean {
  const { selection, doc } = state
  // A picture on its own.
  if (selection instanceof NodeSelection) {
    const node = selection.node
    if (node.type.name !== 'image') return false
    if (apply) tr.setNodeMarkup(selection.from, null, { ...node.attrs, keyFact: node.attrs.keyFact ? null : newGroupId() })
    return true
  }
  // The caret in a key fact: the whole fact stops being one.
  if (selection.empty) {
    const { $from } = selection
    const range = markRange(doc, $from.pos, type)
    if (!range) return false
    if (apply) tr.removeMark(range.from, range.to, type)
    return true
  }
  const ranges = selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos }))
  if (!ranges.some((r) => hasTarget(doc, r.from, r.to, type))) return false
  if (!apply) return true
  const on = !ranges.every((r) => allKeyFacts(doc, r.from, r.to, type))
  // Everything marked in one action, including parts that were marked already, becomes one fact.
  const id = newGroupId()
  for (const { from, to } of ranges) {
    if (on) tr.addMark(from, to, type.create({ id }))
    else tr.removeMark(from, to, type)
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'image' && (on || node.attrs.keyFact)) {
        tr.setNodeMarkup(pos, null, { ...node.attrs, keyFact: on ? id : null })
      }
    })
  }
  return true
}

/** Whether there is text that can take the mark, or a picture, between two positions. */
function hasTarget(doc: PMNode, from: number, to: number, type: MarkType): boolean {
  let found = false
  doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (found) return false
    if (node.type.name === 'image' || (node.isInline && parent?.type.allowsMarkType(type))) found = true
    return !found
  })
  return found
}

function allKeyFacts(doc: PMNode, from: number, to: number, type: MarkType): boolean {
  let all = true
  doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (!all) return false
    if (node.type.name === 'image') all = !!node.attrs.keyFact
    else if (node.isInline && parent?.type.allowsMarkType(type)) all = type.isInSet(node.marks) != null
    return all
  })
  return all
}

/** The stretch of a mark (of one group) that a position is in or beside, within its paragraph. */
function markRange(doc: PMNode, pos: number, type: MarkType): { from: number; to: number } | null {
  const $pos = doc.resolve(pos)
  let at = $pos.start()
  let run: { from: number; to: number; id: string | null } | null = null
  let found: { from: number; to: number } | null = null
  $pos.parent.forEach((child) => {
    const childFrom = at
    at += child.nodeSize
    if (!type.isInSet(child.marks)) {
      run = null
      return
    }
    const id = markGroup(child.marks)
    if (run && run.id === id) run.to = at
    else run = { from: childFrom, to: at, id }
    // The same object, so it keeps growing to the end of the run.
    if (!found && pos >= run.from && pos <= run.to) found = run
  })
  return found
}

const isKeyFact = (marks: readonly { type: { name: string } }[]) => marks.some((m) => m.type.name === 'keyFact')

/** Table parts: a table never joins a fact, and what is marked inside is shown without the grid. */
const TABLE_PARTS = new Set(['table', 'tableRow', 'tableCell', 'tableHeader'])

/**
 * Every key fact in a note, in order. A fact is a stretch of marked text and pictures: it runs on
 * across paragraphs, bullets, headings, empty lines, line breaks and spaces, and ends at unmarked
 * words, an unmarked picture or a table. Each notes the heading it is under.
 */
export function readKeyFacts(doc: PMNode): KeyFactItem[] {
  const items: KeyFactItem[] = []
  let heading: string | null = null
  let current: { from: number; to: number; heading: string | null; group: string | null } | null = null
  const close = () => {
    if (!current) return
    const item = makeItem(doc, current)
    if (item) items.push(item)
    current = null
  }
  // A different group ends the fact, however close the next one sits.
  const extend = (from: number, to: number, group: string | null) => {
    if (current && current.group !== group) close()
    if (!current) current = { from, to, heading, group }
    else current.to = to
  }
  const walk = (node: PMNode, pos: number) => {
    if (node.type.name === 'image') {
      if (node.attrs.keyFact && node.attrs.src) extend(pos, pos + node.nodeSize, pictureGroup(node.attrs.keyFact))
      else close()
      return
    }
    // Code blocks and display formulas cannot carry the mark: inside a fact they join it, and they never start or end one.
    if (node.type.spec.code) return
    if (node.isTextblock) {
      node.forEach((child, offset) => {
        const at = pos + 1 + offset
        const marked = isKeyFact(child.marks)
        const group = markGroup(child.marks)
        if (child.isText) {
          if (marked) extend(at, at + child.nodeSize, group)
          // Inline code cannot carry the mark, so it joins a fact rather than ending it.
          else if (/\S/.test(child.text ?? '') && !child.marks.some((m) => m.type.name === 'code')) close()
        } else if (child.type.name === 'hardBreak') {
          if (marked) extend(at, at + child.nodeSize, group)
        } else if (marked) extend(at, at + child.nodeSize, group)
        else close()
      })
      // Read after the line, so a marked heading is a fact under the heading before it.
      if (node.type.name === 'heading') heading = node.textContent.trim() || heading
      return
    }
    if (node.isLeaf) return
    const table = TABLE_PARTS.has(node.type.name)
    if (table) close()
    node.forEach((child, offset) => walk(child, pos + (node === doc ? 0 : 1) + offset))
    if (table) close()
  }
  walk(doc, 0)
  close()
  return items
}

function makeItem(doc: PMNode, span: { from: number; to: number; heading: string | null }): KeyFactItem | null {
  const content = (doc.slice(span.from, span.to, true).content.toJSON() as JSONContent[] | null) ?? []
  numberFromStart(doc.resolve(span.from), content)
  const cleaned = collapse(clean(content))
  // A fact of nothing but spaces is a slip, not a fact.
  if (!cleaned.length) return null
  const first = doc.nodeAt(span.from)
  const picture = first?.type.name === 'image' && span.to === span.from + first.nodeSize
  return { from: span.from, to: span.to, heading: span.heading, picture, content: cleaned }
}

/** A slice opens at its start inside the lists it was cut from; a numbered one keeps counting from the item it was cut at. */
function numberFromStart($from: ResolvedPos, content: JSONContent[]) {
  let node: JSONContent | undefined = content[0]
  for (let depth = 1; node && depth <= $from.depth; depth++) {
    const real = $from.node(depth)
    if (real.type.name === 'orderedList') {
      node.attrs = { ...node.attrs, start: ((real.attrs.start as number | undefined) ?? 1) + $from.index(depth) }
    }
    node = node.content?.[0]
  }
}

const PLAIN_LISTS = new Set(['bulletList', 'orderedList'])
const isList = (n: JSONContent | undefined) => n != null && PLAIN_LISTS.has(n.type ?? '')

/**
 * A fact cut from inside a list comes wrapped in the bullets above it, which have no text of their own here.
 * Those wrappers go, so a phrase in a sub-bullet shows as its own line; a bullet that holds only a list is
 * marked bare, so it shows no bullet of its own.
 */
function collapse(content: JSONContent[]): JSONContent[] {
  let out = content
  while (out.length === 1 && isList(out[0]) && out[0].content?.length === 1) {
    const item = out[0].content[0]
    const inner = item.content ?? []
    if (inner.length === 1 && isList(inner[0])) out = inner
    else if (out[0].type === 'bulletList') {
      out = inner
      break
    } else break
  }
  return out.map(bare)
}

function bare(node: JSONContent): JSONContent {
  if (!node.content) return node
  const content = node.content.map(bare)
  if (node.type === 'listItem' && content.length === 1 && isList(content[0])) return { ...node, attrs: { bare: true }, content }
  return { ...node, content }
}

/** What the page keeps of a fact: no stray spaces or empty lines, only the marks it can show, pictures by address. */
function clean(nodes: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = []
  for (const node of nodes) {
    if (TABLE_PARTS.has(node.type ?? '')) {
      out.push(...clean(node.content ?? []))
    } else if (node.type === 'image') {
      const src = node.attrs?.src
      if (typeof src === 'string' && src) out.push({ type: 'image', attrs: { src } })
    } else if (node.type === 'text') {
      out.push(cleanText(node))
    } else if (node.type === 'hardBreak') {
      out.push({ type: 'hardBreak' })
    } else if (node.type === 'horizontalRule') {
      out.push({ type: 'horizontalRule' })
    } else if (node.type === 'mathInline') {
      out.push({ type: 'mathInline', attrs: { tex: String(node.attrs?.tex ?? '') } })
    } else if (node.type === 'mathBlock') {
      out.push({ type: 'mathBlock', attrs: { tex: String(node.attrs?.tex ?? '') } })
    } else {
      const textblock = TEXTBLOCKS.has(node.type ?? '')
      const inner = clean(textblock ? trimEdges(node.content ?? []) : (node.content ?? []))
      if (!inner.length || (textblock && !hasContent(inner))) continue
      out.push({ type: node.type, ...keptAttrs(node), content: inner })
    }
  }
  return out
}

function cleanText(node: JSONContent): JSONContent {
  const marks: { type: string; attrs?: Record<string, unknown> }[] = []
  for (const m of node.marks ?? []) {
    if (SHOWN_MARKS.has(m.type)) marks.push({ type: m.type })
    // Highlight and text colour and font; the size is left out so a fact reads evenly.
    else if (m.type === 'highlight') {
      const color = safeColor(m.attrs?.color)
      if (color) marks.push({ type: 'highlight', attrs: { color } })
    } else if (m.type === 'textStyle') {
      const attrs: Record<string, unknown> = {}
      const color = safeColor(m.attrs?.color)
      const fontFamily = safeFont(m.attrs?.fontFamily)
      if (color) attrs.color = color
      if (fontFamily) attrs.fontFamily = fontFamily
      if (Object.keys(attrs).length) marks.push({ type: 'textStyle', attrs })
    } else if (m.type === 'link') marks.push({ type: 'link' })
  }
  return marks.length ? { type: 'text', text: node.text ?? '', marks } : { type: 'text', text: node.text ?? '' }
}

const TEXTBLOCKS = new Set(['paragraph', 'heading', 'codeBlock'])

/** Unmarked spaces at the ends of a line go; marked ones, and spaces between words, stay. */
function trimEdges(nodes: JSONContent[]): JSONContent[] {
  const blank = (n: JSONContent) => n.type === 'text' && !isKeyFact((n.marks ?? []).map((m) => ({ type: { name: m.type } }))) && !/\S/.test(n.text ?? '')
  let start = 0
  let end = nodes.length
  while (start < end && blank(nodes[start])) start++
  while (end > start && blank(nodes[end - 1])) end--
  return nodes.slice(start, end)
}

function hasContent(nodes: JSONContent[]): boolean {
  return nodes.some((n) => (n.type === 'text' ? /\S/.test(n.text ?? '') : n.type !== 'hardBreak'))
}

function keptAttrs(node: JSONContent): { attrs?: Record<string, unknown> } {
  const a = node.attrs ?? {}
  const kept: Record<string, unknown> = {}
  if (node.type === 'heading' && a.level != null) kept.level = a.level
  if ((node.type === 'paragraph' || node.type === 'heading') && ALIGNS.has(a.textAlign as string)) kept.textAlign = a.textAlign
  if (node.type === 'orderedList' && a.start != null && a.start !== 1) kept.start = a.start
  if (node.type === 'taskItem') kept.checked = !!a.checked
  return Object.keys(kept).length ? { attrs: kept } : {}
}

/** The plain text of a piece of a fact. */
function plain(nodes: JSONContent[]): string {
  const inline = (n: JSONContent) => n.type === 'text' || n.type === 'hardBreak' || n.type === 'mathInline'
  return nodes
    .map((n) =>
      n.type === 'text'
        ? (n.text ?? '')
        : n.type === 'hardBreak'
          ? ' '
          : n.type === 'mathInline' || n.type === 'mathBlock'
            ? String(n.attrs?.tex ?? '')
            : plain(n.content ?? []),
    )
    .join(nodes.every(inline) ? '' : ' ')
}

function hasImage(nodes: JSONContent[]): boolean {
  return nodes.some((n) => n.type === 'image' || hasImage(n.content ?? []))
}

/** The fact as plain text, for a tooltip or a label. */
export function keyFactText(item: KeyFactItem): string {
  const text = plain(item.content).replace(/\s+/g, ' ').trim()
  return text || (hasImage(item.content) ? 'Picture' : '')
}

/** Selects a key fact in the note: its text and pictures, or just its picture. */
export function selectKeyFact(editor: Editor, item: KeyFactItem, focus: boolean) {
  const chain = editor.chain()
  if (focus) chain.focus(undefined, { scrollIntoView: false })
  if (item.picture) chain.setNodeSelection(item.from).run()
  else if (picturesOnly(editor.state.doc, item.from, item.to) >= 0) {
    chain.run()
    const { doc, tr } = editor.state
    const first = picturesOnly(doc, item.from, item.to)
    editor.view.dispatch(tr.setSelection(NodeSelection.create(doc, first)).setMeta(picked, { from: item.from, to: item.to }))
  } else {
    chain.run()
    const { doc, tr } = editor.state
    // Ends beside a picture or between blocks are moved to the nearest text.
    editor.view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(item.from), doc.resolve(item.to))))
  }
}
