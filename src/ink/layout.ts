import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'

export interface Block {
  pos: number
  top: number
  bid: string | null
}

/**
 * Call `visit` for every block a wrapped picture can sit inside, in reading
 * order: paragraphs and headings, including those in lists and quotes. Code
 * keeps its own shape and a table cell would clip the picture, so those are
 * left out.
 */
export function eachHost(doc: PMNode, visit: (node: PMNode, pos: number) => void) {
  doc.descendants((node, pos) => {
    const name = node.type.name
    if (name === 'codeBlock' || name === 'table') return false
    if (!node.isTextblock) return true
    visit(node, pos)
    return false
  })
}

/** Where every block a wrapped picture can sit inside is on the page right now, in reading order. */
export function measureHosts(editor: Editor): Block[] {
  const view = editor.view
  const dom = view.dom as HTMLElement
  const rect = dom.getBoundingClientRect()
  const scale = rect.width / dom.offsetWidth || 1
  const hosts: Block[] = []
  eachHost(view.state.doc, (node, pos) => {
    const el = view.nodeDOM(pos)
    if (!(el instanceof HTMLElement)) return
    hosts.push({ pos, top: (el.getBoundingClientRect().top - rect.top) / scale, bid: (node.attrs.bid as string | null) ?? null })
  })
  return hosts
}

/** Where things are on the page right now, in page units from the top-left of the text column. */
export interface Layout {
  /** How much the page is shrunk to fit the screen (1 at full size). */
  scale: number
  width: number
  /** The top-level blocks, in order. */
  blocks: Block[]
  /** Top of every block that has an id, including ones nested in lists and quotes. */
  tops: Map<string, number>
}

/** Measure the page as it is laid out now. `full` also measures every block. */
export function measure(editor: Editor, full: boolean): Layout {
  const view = editor.view
  const dom = view.dom as HTMLElement
  const rect = dom.getBoundingClientRect()
  const scale = rect.width / dom.offsetWidth || 1
  const blocks: Block[] = []
  const tops = new Map<string, number>()
  if (full) {
    const doc = view.state.doc
    const topOf = (pos: number) => {
      const el = view.nodeDOM(pos)
      return el instanceof HTMLElement ? (el.getBoundingClientRect().top - rect.top) / scale : null
    }
    doc.forEach((node, pos) => {
      const top = topOf(pos)
      if (top == null) return
      const bid = (node.attrs.bid as string | null) ?? null
      blocks.push({ pos, top, bid })
      if (bid) tops.set(bid, top)
    })
    doc.descendants((node, pos, parent) => {
      const bid = node.attrs.bid as string | null
      if (parent !== doc && bid && !tops.has(bid)) {
        const top = topOf(pos)
        if (top != null) tops.set(bid, top)
      }
      return true
    })
  }
  return { scale, width: dom.offsetWidth, blocks, tops }
}
