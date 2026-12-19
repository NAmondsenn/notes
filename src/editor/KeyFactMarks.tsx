import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { keyFactText, readKeyFacts, selectKeyFact, type KeyFactItem } from './keyFacts'

/** Dots closer than this, in px on the page, are drawn as one. */
const MERGE = 12

interface Spot {
  item: KeyFactItem
  /** Middle of the fact's first line, from the top of the text column, unscaled. */
  y: number
  /** The same place within everything the canvas scrolls through. */
  scrollY: number
  label: string
}

/**
 * Where a note's key facts are: a dot in the margin beside each one, and a mark for each on a
 * strip by the scroll bar, so they can be found from anywhere in a long note.
 */
export function KeyFactMarks({
  editor,
  wrap,
  canvas,
  rail,
  scale,
  focus,
}: {
  editor: Editor
  /** The text column the dots sit beside. */
  wrap: HTMLElement | null
  /** What scrolls. */
  canvas: HTMLElement | null
  /** Where the strip goes, over the canvas. */
  rail: HTMLElement | null
  scale: number
  /** Whether choosing a fact also puts the caret there (not on phones, where it would bring up the keyboard). */
  focus: boolean
}) {
  const [spots, setSpots] = useState<Spot[]>([])
  const [height, setHeight] = useState(0)
  const [gutter, setGutter] = useState(0)

  useEffect(() => {
    if (!wrap || !canvas) return
    let frame = 0
    let facts: KeyFactItem[] = []
    let read: PMNode | null = null
    const measure = () => {
      frame = 0
      if (editor.isDestroyed) return
      const doc = editor.state.doc
      if (doc !== read) {
        read = doc
        facts = readKeyFacts(doc, { pages: false })
      }
      const top = wrap.getBoundingClientRect().top
      const canvasTop = canvas.getBoundingClientRect().top - canvas.scrollTop
      const next: Spot[] = []
      for (const item of facts) {
        const box = boxOf(editor, item)
        if (!box) continue
        const middle = (box.top + box.bottom) / 2
        next.push({ item, y: (middle - top) / scale, scrollY: middle - canvasTop, label: keyFactText(item) })
      }
      // Most changes move nothing, and then nothing is drawn again.
      setSpots((now) => (sameSpots(now, next) ? now : next))
      setHeight(canvas.scrollHeight)
      setGutter(canvas.offsetWidth - canvas.clientWidth)
    }
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    soon()
    // Layout moves with every change, with pages view laying the note out again, and with the window.
    editor.on('transaction', soon)
    const observer = new ResizeObserver(soon)
    observer.observe(wrap)
    observer.observe(canvas)
    return () => {
      editor.off('transaction', soon)
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [editor, wrap, canvas, scale])

  if (!spots.length) return null

  const choose = (spot: Spot) => {
    selectKeyFact(editor, spot.item, focus)
    if (!canvas) return
    // A third of the way down, like jumping from the Key facts page.
    canvas.scrollTo({ top: Math.max(0, spot.scrollY - canvas.clientHeight / 3), behavior: 'smooth' })
  }

  const dots = merge(spots, (s) => s.y)
  const ticks = merge(spots, (s) => (height ? (s.scrollY / height) * (canvas?.clientHeight ?? 0) : 0))

  return (
    <>
      {wrap &&
        createPortal(
          <div className="kf-dots" aria-hidden="true" data-ink-ui="">
            {dots.map(({ at, group }) => (
              <button
                key={`${group[0].item.from}-${at}`}
                type="button"
                tabIndex={-1}
                className="kf-dot"
                style={{ top: at }}
                title={titleOf(group)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(group[0])}
              />
            ))}
          </div>,
          wrap,
        )}
      {rail &&
        createPortal(
          <nav className="kf-rail" aria-label="Key facts in this note" style={{ right: gutter + 3 }}>
            {ticks.map(({ at, group }) => (
              <button
                key={`${group[0].item.from}-${at}`}
                type="button"
                className="kf-tick"
                style={{ top: at }}
                title={titleOf(group)}
                aria-label={titleOf(group)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(group[0])}
              />
            ))}
          </nav>,
          rail,
        )}
    </>
  )
}

/** The fact's first line on screen: its picture, or the start of its text. */
function boxOf(editor: Editor, item: KeyFactItem): { top: number; bottom: number } | null {
  try {
    if (editor.state.doc.nodeAt(item.from)?.type.name === 'image') {
      const dom = editor.view.nodeDOM(item.from)
      return dom instanceof HTMLElement ? dom.getBoundingClientRect() : null
    }
    return editor.view.coordsAtPos(Math.min(item.from + 1, item.to))
  } catch {
    // A position the view has not drawn yet; it is measured again on the next change.
    return null
  }
}

function sameSpots(a: Spot[], b: Spot[]): boolean {
  return a.length === b.length && a.every((s, i) => s.item === b[i].item && s.y === b[i].y && s.scrollY === b[i].scrollY)
}

/** Spots within MERGE px of the first in a group share one dot. */
function merge(spots: Spot[], place: (spot: Spot) => number): { at: number; group: Spot[] }[] {
  const out: { at: number; group: Spot[] }[] = []
  for (const spot of [...spots].sort((a, b) => place(a) - place(b))) {
    const at = Math.round(place(spot))
    const last = out[out.length - 1]
    if (last && at - last.at < MERGE) last.group.push(spot)
    else out.push({ at, group: [spot] })
  }
  return out
}

function titleOf(group: Spot[]): string {
  const first = group[0].label
  const short = first.length > 80 ? `${first.slice(0, 79)}…` : first
  return group.length > 1 ? `${short} (+${group.length - 1} more)` : short
}
