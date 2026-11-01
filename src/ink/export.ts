import type { Editor } from '@tiptap/core'
import { withoutGaps } from '../editor/paginationLayout'
import { overlayOf } from './extension'
import { measure } from './layout'
import { outlineOf, strokePad, type Overlay, type Stroke } from './model'

/** A picture to place after one of the note's top-level blocks when exporting. */
export interface ExtraPicture {
  /** Index of the block it follows (-1 for before the first). */
  after: number
  top: number
  src: string
  /** Size on the page, in CSS pixels. */
  w: number
  h: number
}

/** Handwriting taller than this is split into several pictures so none is shrunk to fit a page. */
const BAND = 900
const SHARPNESS = 2
const INK = '#1d1d1b'

interface Cluster {
  after: number
  strokes: { stroke: Stroke; top: number }[]
  left: number
  top: number
  right: number
  bottom: number
}

function render(cluster: Cluster): string | null {
  const width = Math.ceil(cluster.right - cluster.left)
  const height = Math.ceil(cluster.bottom - cluster.top)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, width * SHARPNESS)
  canvas.height = Math.max(1, height * SHARPNESS)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.scale(SHARPNESS, SHARPNESS)
  ctx.translate(-cluster.left, -cluster.top)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const { stroke, top } of cluster.strokes) {
    ctx.globalAlpha = stroke.m ? 0.4 : 1
    ctx.strokeStyle = stroke.c === 'auto' ? INK : stroke.c
    ctx.lineWidth = stroke.s
    ctx.stroke(new Path2D(outlineOf(stroke, stroke.x, top)))
  }
  return canvas.toDataURL('image/png')
}

/**
 * Word has no equivalent of handwriting laid over the text, so for export the
 * handwriting near each block is turned into a picture that follows that
 * block, and free pictures are placed after the block they sit beside.
 */
export function overlayPictures(editor: Editor): ExtraPicture[] {
  const overlay = overlayOf(editor.state)
  if (!overlay.length) return []
  // The gaps of pages view are no part of the note, and they would move handwriting against its text.
  const column = editor.view.dom.closest<HTMLElement>('.doc-wrap')
  const layout = column ? withoutGaps(column, () => measure(editor, true)) : measure(editor, true)
  const topOf = (object: Overlay) => (object.pin ? 0 : (layout.tops.get(object.a) ?? 0)) + object.y
  const blockAt = (y: number) => {
    let index = -1
    layout.blocks.forEach((block, i) => {
      if (block.top <= y) index = i
    })
    return index
  }

  const out: ExtraPicture[] = []
  const strokes: { stroke: Stroke; top: number }[] = []
  for (const object of overlay) {
    const top = topOf(object)
    if (object.t === 'i') out.push({ after: blockAt(top), top, src: object.src, w: object.w, h: object.h })
    else strokes.push({ stroke: object, top })
  }
  strokes.sort((a, b) => a.top - b.top)

  let cluster: Cluster | null = null
  const finish = () => {
    if (!cluster) return
    const src = render(cluster)
    if (src) {
      out.push({
        after: cluster.after,
        top: cluster.top,
        src,
        w: Math.ceil(cluster.right - cluster.left),
        h: Math.ceil(cluster.bottom - cluster.top),
      })
    }
    cluster = null
  }
  for (const item of strokes) {
    const { stroke, top } = item
    const pad = strokePad(stroke)
    const after = blockAt(top)
    if (cluster && (cluster.after !== after || top + stroke.h + pad - cluster.top > BAND)) finish()
    cluster ??= { after, strokes: [], left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
    cluster.strokes.push(item)
    cluster.left = Math.min(cluster.left, stroke.x - pad)
    cluster.top = Math.min(cluster.top, top - pad)
    cluster.right = Math.max(cluster.right, stroke.x + stroke.w + pad)
    cluster.bottom = Math.max(cluster.bottom, top + stroke.h + pad)
  }
  finish()

  return out.sort((a, b) => a.after - b.after || a.top - b.top)
}
