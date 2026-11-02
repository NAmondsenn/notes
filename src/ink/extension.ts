import { Extension, type Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { gapFree } from '../editor/paginationLayout'
import { eachHost, measure } from './layout'
import { COLUMN_WIDTH, WRAP_GAP, type Overlay, type Picture } from './model'

/**
 * The document carries its pen strokes and free pictures in an `overlay`
 * attribute, so they are saved, synced and undone together with the text.
 */
export const NoteDocument = Document.extend({
  addAttributes() {
    return {
      overlay: { default: [], rendered: false },
    }
  },
})

/** Kinds of block that handwriting can be anchored to. */
const ANCHOR_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'bulletList',
  'orderedList',
  'taskList',
  'table',
  'image',
  'horizontalRule',
]

export function newId(): string {
  return Math.random().toString(36).slice(2, 10)
}

export function overlayOf(state: EditorState): Overlay[] {
  const value = state.doc.attrs.overlay as unknown
  return Array.isArray(value) ? (value as Overlay[]) : []
}

export function setOverlay(tr: Transaction, overlay: Overlay[]): Transaction {
  return tr.setDocAttribute('overlay', overlay)
}

/** What the ink layer and the editor plugins share. */
export interface AnchorTops {
  /** Where each anchor block currently sits, kept up to date by the ink layer after every layout. */
  tops: Map<string, number>
  /** A wrapped picture being dragged: where it would be if let go now. */
  preview: { id: string; a: string; x: number; y: number } | null
  /** Called when a wrapped picture is pressed, so the ink layer can select and drag it. */
  grab: ((id: string, event: PointerEvent) => void) | null
}

/**
 * A wrapped picture is a float at the start of its anchor paragraph. It is
 * pushed down and across to where the picture was placed, and `shape-outside`
 * lets the lines above it run full width, so text flows around the picture
 * itself rather than around the space used to position it.
 */
/** With less room than this beside a picture, text goes above and below it rather than in a sliver next to it. */
const MIN_BESIDE = 140

/** The block a wrapped picture sits in: where its text starts across the column, and how wide it is. */
interface Span {
  left: number
  width: number
  /** In a list, where bullets and numbers hang to the left of the text and need room of their own. */
  listed: boolean
}

const WHOLE_COLUMN: Span = { left: 0, width: COLUMN_WIDTH, listed: false }
/** Extra space between a picture and list text to its right, for the bullets. */
const BULLET_ROOM = 12

function floatStyle(picture: Picture, host: Span): string {
  // It hangs from whichever side of its block it is nearer, and the text takes the other side.
  const onLeft = picture.x + picture.w / 2 < host.left + host.width / 2
  const top = Math.max(0, picture.y)
  const inner = onLeft ? picture.x - host.left : host.left + host.width - (picture.x + picture.w)
  const rest = host.width - picture.w - inner
  const gap = WRAP_GAP + (onLeft && host.listed ? BULLET_ROOM : 0)
  const outer = rest - gap < MIN_BESIDE ? Math.max(gap, rest) : gap
  const sides = onLeft ? `${outer}px ${WRAP_GAP}px ${inner}px` : `${inner}px ${WRAP_GAP}px ${outer}px`
  return (
    `float:${onLeft ? 'left' : 'right'};width:${picture.w}px;height:${picture.h}px;` +
    // Pages view moves the picture by setting --wrap-y, when its sheet is not its paragraph's.
    `margin:var(--wrap-y, ${top}px) ${sides};shape-outside:inset(var(--wrap-y, ${top}px) 0 0 0)`
  )
}

const styled = new WeakMap<HTMLElement, string>()

function restyle(el: HTMLElement, picture: Picture, host: Span) {
  const style = floatStyle(picture, host)
  if (styled.get(el) === style) return
  styled.set(el, style)
  el.style.cssText = style
}

function floatFor(picture: Picture, storage: AnchorTops): HTMLElement {
  const img = document.createElement('img')
  img.className = 'wrap-float'
  img.src = picture.src
  img.alt = ''
  img.draggable = false
  img.contentEditable = 'false'
  img.dataset.wrapId = picture.id
  // Until it is on the page its block can't be measured; the editor corrects this straight after.
  restyle(img, picture, WHOLE_COLUMN)
  img.addEventListener('pointerdown', (event) => storage.grab?.(picture.id, event))
  return img
}

/**
 * The same picture in the same paragraph keeps its element, which is only
 * restyled as it moves or changes size. That keeps dragging smooth.
 */
function floatKey(p: Picture): string {
  return `${p.id}:${p.src.length}:${p.src.slice(-12)}`
}

/** The wrapped pictures as they should be shown now, including one that is being dragged. */
function wrappedPictures(state: EditorState, storage: AnchorTops): Picture[] {
  const pictures: Picture[] = []
  for (const object of overlayOf(state)) {
    if (object.t !== 'i' || object.l !== 'w') continue
    pictures.push(storage.preview?.id === object.id ? { ...object, ...storage.preview } : object)
  }
  return pictures
}

export function anchorTops(editor: Editor): AnchorTops {
  return editor.storage.anchors as AnchorTops
}

/**
 * Put every wrapped picture where it belongs within the block it sits in.
 * This needs the page to be laid out, so it runs after each change to the
 * note and again whenever the ink layer measures the page.
 */
export function placeWrapped(view: EditorView, storage: AnchorTops) {
  const pictures = wrappedPictures(view.state, storage)
  if (!pictures.length) return
  const dom = view.dom as HTMLElement
  const column = dom.getBoundingClientRect()
  if (!column.width) return
  const scale = column.width / dom.offsetWidth || 1
  dom.querySelectorAll<HTMLElement>('img.wrap-float').forEach((el) => {
    const picture = pictures.find((p) => p.id === el.dataset.wrapId)
    const block = el.parentElement
    if (!picture || !block) return
    // In a list or a quote the text starts further in and has less width to itself.
    const box = block.getBoundingClientRect()
    const left = Math.round(((box.left - column.left) / scale) * 10) / 10
    const width = Math.round((box.width / scale) * 10) / 10
    restyle(el, picture, { left, width, listed: block.closest('li') != null })
  })
}

const isEmptyText = (node: PMNode) => node.isTextblock && node.content.size === 0

/**
 * Gives blocks an id when something is anchored to them, and keeps anchors valid:
 *
 * - Splitting a block copies its id, so one of the two halves gets a new one.
 *   The id stays with the half that has the text.
 * - When an anchor block is deleted or merged away, whatever was anchored to
 *   it is handed to the block that took its place, staying where it was.
 */
export const Anchors = Extension.create<Record<string, never>, AnchorTops>({
  name: 'anchors',

  addStorage() {
    return { tops: new Map(), preview: null, grab: null }
  },

  addGlobalAttributes() {
    return [
      {
        types: ANCHOR_TYPES,
        attributes: {
          bid: {
            default: null,
            parseHTML: (el) => el.getAttribute('data-bid'),
            renderHTML: (attrs) => (attrs.bid ? { 'data-bid': attrs.bid } : {}),
          },
        },
      },
    ]
  },

  addProseMirrorPlugins() {
    const storage = this.storage
    const editor = this.editor

    return [
      new Plugin({
        key: new PluginKey('anchors'),

        appendTransaction(transactions, oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null
          const overlay = overlayOf(newState)
          if (!overlay.length) return null

          const tr = newState.tr
          const holders = new Map<string, { pos: number; node: PMNode }>()

          newState.doc.descendants((node, pos) => {
            const id = node.attrs.bid as string | null | undefined
            if (!id) return true
            const first = holders.get(id)
            if (!first) {
              holders.set(id, { pos, node })
            } else if (isEmptyText(first.node) && !isEmptyText(node)) {
              // Enter was pressed at the start of the block: the text moved into the second half.
              tr.setNodeAttribute(first.pos, 'bid', newId())
              holders.set(id, { pos, node })
            } else {
              tr.setNodeAttribute(pos, 'bid', newId())
            }
            return true
          })

          if (overlay.some((o) => !holders.has(o.a))) {
            const before = new Map<string, number>()
            oldState.doc.descendants((node, pos) => {
              if (node.attrs.bid) before.set(node.attrs.bid as string, pos)
              return true
            })
            const mapping = new Mapping()
            for (const each of transactions) mapping.appendMapping(each.mapping)
            // The page hasn't changed yet, so this is where the block was. Goes into the note, so no gaps.
            const tops = gapFree(editor.view.dom, () => measure(editor, true).tops)

            const next = overlay.map((object) => {
              if (holders.has(object.a)) return object
              const from = before.get(object.a)
              const doc = tr.doc
              const target = Math.min(from == null ? 0 : mapping.map(from, -1), doc.content.size)
              const index = Math.min(doc.resolve(target).index(0), doc.childCount - 1)
              let pos = 0
              for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize
              const block = doc.child(index)
              let id = block.attrs.bid as string | null
              if (!id && ANCHOR_TYPES.includes(block.type.name)) {
                id = newId()
                tr.setNodeAttribute(pos, 'bid', id)
              }
              if (!id) return object
              // Until the page has been laid out again, remember where it was on the page.
              const top = object.pin ? 0 : (tops.get(object.a) ?? 0)
              return { ...object, a: id, y: top + object.y, pin: 1 as const }
            })
            setOverlay(tr, next)
          }

          return tr.steps.length ? tr : null
        },
      }),

      new Plugin({
        key: new PluginKey('wrappedPictures'),
        props: {
          decorations(state) {
            const pictures = wrappedPictures(state, storage)
            if (!pictures.length) return null
            const at = new Map<string, number>()
            eachHost(state.doc, (node, pos) => {
              if (node.attrs.bid) at.set(node.attrs.bid as string, pos)
            })
            const floats: Decoration[] = []
            for (const picture of pictures) {
              const pos = at.get(picture.a)
              // Without a paragraph to sit in, the ink layer shows it in front of the text instead.
              if (pos == null || picture.pin) continue
              floats.push(
                Decoration.widget(pos + 1, () => floatFor(picture, storage), {
                  side: -1,
                  ignoreSelection: true,
                  // Presses on the picture are for moving it, not for the text cursor.
                  stopEvent: () => true,
                  key: floatKey(picture),
                }),
              )
            }
            return DecorationSet.create(state.doc, floats)
          },
        },
        view: () => ({
          update(view) {
            placeWrapped(view, storage)
          },
        }),
      }),
    ]
  },
})
