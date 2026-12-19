// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { KeyFactsBlock } from './KeyFactsView'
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
