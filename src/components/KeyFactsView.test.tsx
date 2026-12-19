// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { KeyFactsBlock } from './KeyFactsView'
import { placeFree } from './KeyFactPage'
import type { Overlay } from '../ink/model'
import type { KeyFactItem } from '../editor/keyFacts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (fact: KeyFactItem, onOpen = () => {}) => act(() => root.render(createElement(KeyFactsBlock, { fact, onOpen })))

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })

const fact: KeyFactItem = {
  picture: false,
  from: 1,
  to: 20,
  heading: null,
  content: [
    text('Efficiency is defined by:'),
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [text('Time'), { type: 'bulletList', content: [{ type: 'listItem', content: [text('Steps')] }] }] },
        { type: 'listItem', content: [text('Space')] },
      ],
    },
    { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } },
  ],
}

describe('KeyFactsBlock', () => {
  test('a block fact is one button holding its list, nested list and picture', () => {
    const open = vi.fn()
    show(fact, open)
    const buttons = host.querySelectorAll('button.kf-fact')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].querySelectorAll('ul')).toHaveLength(2)
    expect(buttons[0].querySelectorAll('li')).toHaveLength(3)
    expect(buttons[0].querySelector('img')).not.toBeNull()
    act(() => (buttons[0] as HTMLButtonElement).click())
    expect(open).toHaveBeenCalledTimes(1)
  })

  test('a picture that has not arrived says so', () => {
    show({ ...fact, picture: true, content: [{ type: 'image', attrs: { src: 'asset:abc' } }] })
    expect(host.querySelector('img')).toBeNull()
    expect(host.textContent).toContain('Picture still on its way to this device')
  })

  test('code blocks and display formulas inside a fact are shown, and a bare bullet has its own class', () => {
    show({
      ...fact,
      content: [
        { type: 'codeBlock', content: [{ type: 'text', text: 'x = 1' }] },
        { type: 'mathBlock', attrs: { tex: 'x^2' } },
        { type: 'bulletList', content: [{ type: 'listItem', attrs: { bare: true }, content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [text('in')] }] }] }] },
      ],
    })
    expect(host.querySelector('pre')?.textContent).toBe('x = 1')
    expect(host.querySelector('.kf-math')?.textContent).toBe('x^2')
    expect(host.querySelector('li.kf-bare')).not.toBeNull()
  })

  const marked = (t: string, marks: { type: string; attrs?: Record<string, unknown> }[]) => ({ type: 'paragraph', content: [{ type: 'text', text: t, marks }] })

  test('a quote renders as a blockquote with its class, a rule as an hr, and alignment is kept', () => {
    show({
      ...fact,
      content: [
        { type: 'blockquote', content: [text('Quoted')] },
        { type: 'horizontalRule' },
        { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'Mid' }] },
      ],
    })
    expect(host.querySelector('blockquote.kf-quote')?.textContent).toBe('Quoted')
    expect(host.querySelector('hr')).not.toBeNull()
    expect((host.querySelector('.kf-fact > div:last-child') as HTMLElement).style.textAlign).toBe('center')
  })

  test('highlight and text colour come through, and a dark highlight turns the text light', () => {
    show({
      ...fact,
      content: [
        marked('soft', [{ type: 'highlight', attrs: { color: '#fff3a0' } }]),
        marked('deep', [{ type: 'highlight', attrs: { color: '#1a237e' } }]),
        marked('red', [{ type: 'textStyle', attrs: { color: '#d00000', fontFamily: 'Georgia, serif' } }]),
      ],
    })
    const marks = host.querySelectorAll('mark')
    expect((marks[0] as HTMLElement).style.backgroundColor).not.toBe('')
    expect((marks[1] as HTMLElement).style.color).toBe('rgb(255, 255, 255)')
    const red = host.querySelector('span.kf-colour') as HTMLElement
    expect(red.style.color).toBe('rgb(208, 0, 0)')
    expect(red.style.fontFamily).toContain('Georgia')
  })

  test('a link is not an anchor, and an unsafe colour is dropped', () => {
    show({
      ...fact,
      content: [
        marked('site', [{ type: 'link', attrs: { href: 'https://example.com' } }]),
        marked('bad', [{ type: 'textStyle', attrs: { color: 'url(javascript:alert(1))' } }]),
        marked('worse', [{ type: 'highlight', attrs: { color: 'expression(alert(1))' } }]),
      ],
    })
    expect(host.querySelector('a')).toBeNull()
    expect(host.querySelector('.kf-link')?.textContent).toBe('site')
    expect(host.querySelector('.kf-colour')).toBeNull()
    expect((host.querySelector('mark') as HTMLElement | null)?.getAttribute('style') ?? '').not.toContain('expression')
    expect(host.innerHTML).not.toContain('javascript')
  })
})

describe('a fact with free pictures and handwriting', () => {
  const GAP = 'Inner loop never executed so          = N-1'
  const pic = { t: 'i' as const, id: 'p1', a: 'L1', x: 200, y: 10, w: 60, h: 20, src: 'data:image/png;base64,BBBB' }
  const ink = { t: 's' as const, id: 's1', a: 'L1', x: 4, y: 6, w: 10, h: 10, c: 'auto', s: 2, p: '0,0,20,20' }
  const page = (items: Overlay[]): KeyFactItem => ({
    ...fact,
    content: [text(GAP)],
    page: {
      content: [{ type: 'bulletList', attrs: { bid: 'L1' }, content: [{ type: 'listItem', content: [text(GAP)] }] }],
      items,
    },
  })

  // jsdom lays nothing out: the list sits 40 down the column, and the fact has half the column's width.
  let restore: (() => void)[] = []
  beforeEach(() => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.dataset.bid === 'L1' ? 40 : 0
      return { x: 0, y: top, top, left: 0, right: 0, bottom: top, width: 0, height: 0, toJSON: () => ({}) } as DOMRect
    })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('kf-page-fit') ? 313 : 0
      },
    })
    restore = [() => rect.mockRestore(), () => delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth]
  })
  afterEach(() => restore.forEach((r) => r()))

  test('placeFree puts an item at its anchor top plus y, all scaled to fit', () => {
    const out = placeFree([pic], new Map([['L1', 40]]), { docHeight: 100, available: 313 })
    expect(out.scale).toBe(0.5)
    expect(out.boxes).toEqual([{ item: pic, left: 100, top: 25, width: 30, height: 10 }])
    expect(out.height).toBe(50)
  })

  test('placeFree makes room for an item past the column, and never enlarges', () => {
    const wide = { ...pic, x: -26, y: -60 }
    const out = placeFree([wide], new Map([['L1', 40]]), { docHeight: 100, available: 2000 })
    expect(out.scale).toBe(1)
    // 26 to the left of the column and 20 above the text.
    expect(out.sheetLeft).toBe(26)
    expect(out.sheetTop).toBe(20)
    expect(out.boxes[0]).toMatchObject({ left: 0, top: 0 })
    expect(out.height).toBe(120)
  })

  test('the picture is drawn over the gap in its line, scaled with the text', () => {
    const open = vi.fn()
    show(page([pic, ink]), open)
    expect(host.querySelector('button.kf-fact')).toBeNull()
    const sheet = host.querySelector('.kf-page-doc') as HTMLElement
    expect(sheet.classList.contains('doc')).toBe(true)
    expect(sheet.querySelector('ul[data-bid="L1"] > li > p')?.textContent).toBe(GAP)
    expect((host.querySelector('.kf-page-sheet') as HTMLElement).style.transform).toBe('scale(0.5)')
    const img = host.querySelector('img.kf-ink-picture') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(pic.src)
    expect(img.style.left).toBe('100px')
    expect(img.style.top).toBe('25px')
    expect(img.style.width).toBe('30px')
    expect(img.style.height).toBe('10px')
    const svg = host.querySelector('svg.kf-ink-stroke') as SVGElement
    expect(svg.querySelector('path')?.getAttribute('stroke')).toBe('currentColor')
    act(() => (host.querySelector('.kf-page') as HTMLElement).click())
    expect(open).toHaveBeenCalledTimes(1)
  })

  test('a picture behind the text goes under it, and one not on this device yet says so', () => {
    show(page([{ ...pic, l: 'b' }, { ...pic, id: 'p2', src: 'asset:abc' }]))
    expect(host.querySelector('.kf-ink-under img.kf-ink-picture')).not.toBeNull()
    expect(host.querySelector('.kf-ink-over img')).toBeNull()
    expect(host.querySelector('.kf-ink-over .kf-missing')?.textContent).toContain('Picture still on its way to this device')
  })

  test('a wrapped picture in a top-level paragraph gets no bullet room from the list the fact sits in', () => {
    restore.forEach((r) => r())
    // Laid out this time: every block a full column wide from the column's left.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ x: 0, y: 0, top: 0, left: 0, right: 626, bottom: 0, width: 626, height: 0, toJSON: () => ({}) }) as DOMRect,
    )
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('kf-page-doc') ? 626 : 0
      },
    })
    restore = [() => rect.mockRestore(), () => delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth]
    // As on the Key facts page, where every fact is an item of a list.
    const item = document.createElement('li')
    host.append(item)
    const inner = createRoot(item)
    const wrap = { ...pic, x: 20, y: 0, a: 'P1', l: 'w' as const }
    act(() =>
      inner.render(
        createElement(KeyFactsBlock, {
          fact: { ...fact, page: { content: [{ type: 'paragraph', attrs: { bid: 'P1' }, content: [{ type: 'text', text: 'Around it' }] }], items: [wrap] } },
          onOpen: () => {},
        }),
      ),
    )
    const float = item.querySelector('img.kf-wrap-float') as HTMLImageElement
    // On the left of a plain paragraph: the note's gap of 14 beside it, not 14 plus 12 for bullets.
    expect(float.style.float).toBe('left')
    expect(float.style.marginRight).toBe('14px')
    act(() => inner.unmount())
  })

  test('a wrapped picture floats at the start of its paragraph', () => {
    const wrap = { ...pic, x: 500, a: 'P1', l: 'w' as const }
    show({
      ...fact,
      page: { content: [{ type: 'paragraph', attrs: { bid: 'P1' }, content: [{ type: 'text', text: 'Around it' }] }], items: [wrap] },
    })
    const float = host.querySelector('p[data-bid="P1"] > img.kf-wrap-float') as HTMLImageElement
    expect(float).not.toBeNull()
    expect(float.getAttribute('style')).toMatch(/float: ?right/)
    expect(host.querySelector('img.kf-ink-picture')).toBeNull()
  })
})
