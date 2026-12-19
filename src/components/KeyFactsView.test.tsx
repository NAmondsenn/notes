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
})
