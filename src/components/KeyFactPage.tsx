import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import type { JSONContent } from '@tiptap/core'
import { ASSET_PREFIX } from '../lib/assets'
import { floatStyle, WHOLE_COLUMN } from '../ink/extension'
import { COLUMN_WIDTH, strokePad, strokePath, type Overlay, type Picture, type Stroke } from '../ink/model'
import { safeLength, type FactPage } from '../editor/keyFacts'
import { typeset } from '../editor/math'
import { TextRun } from './KeyFactText'

/*
 * A key fact with free pictures or handwriting beside it in the note. Its blocks are laid out as the
 * note lays them out (the same markup under the editor's `.doc` styles, the text column's full
 * width), the whole is shrunk to fit, and each item is put back at its place beside its anchor block.
 */

/** Where one free item goes in the fact as shown, in screen pixels from the fact's top-left. */
export interface FreeBox {
  item: Overlay
  left: number
  top: number
  width: number
  height: number
}

export interface FreeLayout {
  /** How much the note's layout is shrunk to fit (1 at full size, never larger). */
  scale: number
  /** The fact's size as shown. */
  width: number
  height: number
  /** Where the text column's top-left corner is in it: past any item that reaches above or left of the text. */
  sheetLeft: number
  sheetTop: number
  boxes: FreeBox[]
}

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Place free items beside a fact laid out like the note. `tops` holds the top of each anchor block,
 * from the top of the fact's text, in page units; an item sits at (x, anchor top + y), with a stroke
 * given room for its line. Everything, the text included, is scaled to fit `available` (0 when it
 * is not known yet, which leaves it at full size).
 */
export function placeFree(
  items: readonly Overlay[],
  tops: ReadonlyMap<string, number>,
  { docHeight, available, column = COLUMN_WIDTH }: { docHeight: number; available: number; column?: number },
): FreeLayout {
  const raw: FreeBox[] = []
  for (const item of items) {
    const anchor = tops.get(item.a)
    if (anchor == null) continue
    const pad = item.t === 's' ? strokePad(item) : 0
    raw.push({ item, left: item.x - pad, top: anchor + item.y - pad, width: item.w + pad * 2, height: item.h + pad * 2 })
  }
  const left = Math.min(0, ...raw.map((b) => b.left))
  const top = Math.min(0, ...raw.map((b) => b.top))
  const right = Math.max(column, ...raw.map((b) => b.left + b.width))
  const bottom = Math.max(docHeight, ...raw.map((b) => b.top + b.height))
  const scale = available > 0 ? Math.min(1, available / (right - left)) : 1
  return {
    scale,
    width: r2((right - left) * scale),
    height: r2((bottom - top) * scale),
    sheetLeft: r2(-left * scale),
    sheetTop: r2(-top * scale),
    boxes: raw.map((b) => ({
      item: b.item,
      left: r2((b.left - left) * scale),
      top: r2((b.top - top) * scale),
      width: r2(b.width * scale),
      height: r2(b.height * scale),
    })),
  }
}

interface Measured {
  tops: ReadonlyMap<string, number>
  docHeight: number
  available: number
}

const UNMEASURED: Measured = { tops: new Map(), docHeight: 0, available: 0 }

function sameMeasure(a: Measured, b: Measured): boolean {
  if (a.docHeight !== b.docHeight || a.available !== b.available || a.tops.size !== b.tops.size) return false
  for (const [id, top] of a.tops) if (b.tops.get(id) !== top) return false
  return true
}

const round1 = (n: number) => Math.round(n * 10) / 10

/** Wrapped pictures the text flows around, by the paragraph or heading they sit in, as in the note. */
function wrapsIn(page: FactPage): Map<string, Picture[]> {
  const wrapped = new Map<string, Picture[]>()
  for (const item of page.items) {
    if (item.t === 'i' && item.l === 'w') wrapped.set(item.a, [...(wrapped.get(item.a) ?? []), item])
  }
  const hosts = new Map<string, Picture[]>()
  const visit = (nodes: JSONContent[]) => {
    for (const node of nodes) {
      const bid = node.attrs?.bid
      const pictures = typeof bid === 'string' ? wrapped.get(bid) : undefined
      if (pictures && (node.type === 'paragraph' || node.type === 'heading')) hosts.set(bid as string, pictures)
      if (node.type !== 'codeBlock') visit(node.content ?? [])
    }
  }
  visit(page.content)
  return hosts
}

/** One fact laid out like the note, with its free pictures and handwriting in place. Pressing it opens the note there. */
export function KeyFactPage({ page, onOpen }: { page: FactPage; onOpen: () => void }) {
  const fitRef = useRef<HTMLDivElement>(null)
  const docRef = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState<Measured>(UNMEASURED)
  const hosts = useMemo(() => wrapsIn(page), [page])
  const floating = useMemo(() => new Map([...hosts.values()].flat().map((p) => [p.id, p])), [hosts])

  // The thin layer that reads the layout: everything else is worked out by placeFree.
  useLayoutEffect(() => {
    const doc = docRef.current
    const fit = fitRef.current
    if (!doc || !fit) return
    const measure = () => {
      let origin = doc.getBoundingClientRect()
      const scale = origin.width / doc.offsetWidth || 1
      // Wrapped pictures first, as they push the text after them down. Each hangs within its own block.
      if (origin.width) {
        doc.querySelectorAll<HTMLElement>('[data-wrap-id]').forEach((el) => {
          const picture = floating.get(el.dataset.wrapId ?? '')
          const block = el.parentElement
          if (!picture || !block) return
          const box = block.getBoundingClientRect()
          // Only a list in the fact itself: the Key facts page holds every fact in a list item of its own.
          const item = block.closest('li')
          const listed = item != null && doc.contains(item)
          const host = { left: round1((box.left - origin.left) / scale), width: round1(box.width / scale), listed }
          const style = floatStyle(picture, host)
          if (el.dataset.style !== style) {
            el.dataset.style = style
            el.style.cssText = style
          }
        })
        origin = doc.getBoundingClientRect()
      }
      const tops = new Map<string, number>()
      doc.querySelectorAll<HTMLElement>('[data-bid]').forEach((el) => {
        const id = el.dataset.bid
        if (id && !tops.has(id)) tops.set(id, round1((el.getBoundingClientRect().top - origin.top) / scale))
      })
      const next = { tops, docHeight: doc.offsetHeight, available: fit.clientWidth }
      setMeasured((prev) => (sameMeasure(prev, next) ? prev : next))
    }
    measure()
    // Fonts, pictures and formulas settle after the first layout, and the window can change width.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(doc)
    observer.observe(fit)
    return () => observer.disconnect()
  }, [page, floating])

  const free = useMemo(() => page.items.filter((item) => !floating.has(item.id)), [page, floating])
  const layout = placeFree(free, measured.tops, { docHeight: measured.docHeight, available: measured.available })
  const behind = layout.boxes.filter((b) => b.item.t === 'i' && b.item.l === 'b')
  // Pictures first, so that handwriting shows on top of them, as in the note.
  const over = [...layout.boxes.filter((b) => b.item.t === 'i' && b.item.l !== 'b'), ...layout.boxes.filter((b) => b.item.t === 's')]

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    onOpen()
  }

  return (
    // Not a <button>: it holds the note's own blocks (paragraphs, headings, lists), which a button can't.
    <div className="kf-page" role="button" tabIndex={0} title="Show in the note" onClick={onOpen} onKeyDown={onKeyDown}>
      <div ref={fitRef} className="kf-page-fit" style={{ height: layout.height }}>
        <div className="kf-ink-under" aria-hidden="true">
          {behind.map((box) => (
            <FreePicture key={box.item.id} box={box} />
          ))}
        </div>
        <div
          className="kf-page-sheet"
          style={{ left: layout.sheetLeft, top: layout.sheetTop, width: COLUMN_WIDTH, transform: `scale(${layout.scale})` }}
        >
          <div ref={docRef} className="doc kf-page-doc">
            <PageNodes nodes={page.content} hosts={hosts} />
          </div>
        </div>
        <div className="kf-ink-over" aria-hidden="true">
          {over.map((box) => (box.item.t === 's' ? <FreeStroke key={box.item.id} box={box} /> : <FreePicture key={box.item.id} box={box} />))}
        </div>
      </div>
    </div>
  )
}

const MISSING = 'Picture still on its way to this device'

function FreePicture({ box }: { box: FreeBox }) {
  const picture = box.item as Picture
  const style: CSSProperties = { left: box.left, top: box.top, width: box.width, height: box.height }
  return picture.src.startsWith(ASSET_PREFIX) ? (
    <span className="kf-missing kf-ink-missing" style={style}>
      {MISSING}
    </span>
  ) : (
    <img className="kf-ink-picture" src={picture.src} alt="" draggable={false} style={style} />
  )
}

function FreeStroke({ box }: { box: FreeBox }) {
  const stroke = box.item as Stroke
  const pad = strokePad(stroke)
  return (
    <svg
      className={stroke.m ? 'kf-ink-stroke is-marker' : 'kf-ink-stroke'}
      style={{ left: box.left, top: box.top }}
      width={box.width}
      height={box.height}
      viewBox={`0 0 ${stroke.w + pad * 2} ${stroke.h + pad * 2}`}
      preserveAspectRatio="none"
    >
      {/* 'auto' is the page's own text colour, so it shows in light and dark. */}
      <path d={strokePath(stroke)} stroke={stroke.c === 'auto' ? 'currentColor' : stroke.c} strokeWidth={stroke.s} />
    </svg>
  )
}

/** A picture the text flows around, styled where it sits once its block can be measured. */
function WrapFloat({ picture }: { picture: Picture }) {
  const place = (el: HTMLElement | null) => {
    if (!el || el.dataset.style) return
    const style = floatStyle(picture, WHOLE_COLUMN)
    el.dataset.style = style
    el.style.cssText = style
  }
  return picture.src.startsWith(ASSET_PREFIX) ? (
    <span ref={place} className="kf-missing kf-wrap-float" data-wrap-id={picture.id}>
      {MISSING}
    </span>
  ) : (
    <img ref={place} className="kf-wrap-float" data-wrap-id={picture.id} src={picture.src} alt="" draggable={false} />
  )
}

/** A formula, typeset as the note typesets it. */
function MathView({ tex, block }: { tex: string; block: boolean }) {
  const ref = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (ref.current) typeset(ref.current, tex, block)
  }, [tex, block])
  return block ? (
    <div ref={(el) => void (ref.current = el)} className="math-block" />
  ) : (
    <span ref={(el) => void (ref.current = el)} className="math-inline" />
  )
}

function PageNodes({ nodes, hosts }: { nodes: JSONContent[]; hosts: ReadonlyMap<string, Picture[]> }) {
  return (
    <>
      {nodes.map((node, i) => (
        <PageNode key={i} node={node} hosts={hosts} />
      ))}
    </>
  )
}

/**
 * The editor keeps an empty line, or one ending in a line break or a formula, a line high with a
 * break of its own at the end; the same here, so the lines are as tall as in the note.
 */
function trailingBreak(node: JSONContent): ReactNode {
  const last = node.content?.[node.content.length - 1]
  const needed = !last || last.type !== 'text' || (node.type === 'codeBlock' && /\n$/.test(last.text ?? ''))
  return needed ? <br /> : null
}

function alignOf(node: JSONContent): CSSProperties | undefined {
  const a = node.attrs?.textAlign
  return a === 'center' || a === 'right' || a === 'justify' ? { textAlign: a } : undefined
}

/** One block or run as the editor renders it, so the editor's `.doc` styles lay it out the same. */
function PageNode({ node, hosts }: { node: JSONContent; hosts: ReadonlyMap<string, Picture[]> }) {
  const bid = typeof node.attrs?.bid === 'string' ? node.attrs.bid : undefined
  const kids = node.content ? <PageNodes nodes={node.content} hosts={hosts} /> : null
  const floats = bid ? hosts.get(bid)?.map((picture) => <WrapFloat key={picture.id} picture={picture} />) : null
  switch (node.type) {
    case 'text':
      return <TextRun node={node} sized />
    case 'hardBreak':
      return <br />
    case 'mathInline':
      return <MathView tex={String(node.attrs?.tex ?? '')} block={false} />
    case 'mathBlock':
      return <MathView tex={String(node.attrs?.tex ?? '')} block />
    case 'image': {
      const src = String(node.attrs?.src ?? '')
      if (src.startsWith(ASSET_PREFIX)) {
        return (
          <span className="kf-missing kf-page-missing" data-bid={bid}>
            {MISSING}
          </span>
        )
      }
      const align = node.attrs?.align === 'center' || node.attrs?.align === 'right' ? node.attrs.align : undefined
      const width = safeLength(node.attrs?.width)
      return <img src={src} alt="" data-bid={bid} data-align={align} style={width ? { width } : undefined} />
    }
    case 'paragraph':
      return (
        <p data-bid={bid} style={alignOf(node)}>
          {floats}
          {kids}
          {trailingBreak(node)}
        </p>
      )
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))
      const H = `h${level}` as 'h1'
      return (
        <H data-bid={bid} style={alignOf(node)}>
          {floats}
          {kids}
          {trailingBreak(node)}
        </H>
      )
    }
    case 'codeBlock':
      return (
        <pre data-bid={bid}>
          <code>
            {kids}
            {trailingBreak(node)}
          </code>
        </pre>
      )
    case 'blockquote':
      return <blockquote data-bid={bid}>{kids}</blockquote>
    case 'horizontalRule':
      return <hr data-bid={bid} />
    case 'bulletList':
      return <ul data-bid={bid}>{kids}</ul>
    case 'orderedList':
      return (
        <ol data-bid={bid} start={typeof node.attrs?.start === 'number' ? node.attrs.start : undefined}>
          {kids}
        </ol>
      )
    case 'taskList':
      return (
        <ul data-type="taskList" data-bid={bid}>
          {kids}
        </ul>
      )
    case 'taskItem':
      return (
        <li data-checked={node.attrs?.checked ? 'true' : 'false'}>
          <label>
            <span className="kf-page-box" aria-hidden="true" />
          </label>
          <div>{kids}</div>
        </li>
      )
    case 'listItem':
      return <li>{kids}</li>
    default:
      return <div data-bid={bid}>{kids}</div>
  }
}
