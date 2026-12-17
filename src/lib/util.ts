import { useCallback, useEffect, useRef, useState } from 'react'
import { inDemo } from './demoMode'

export function uid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // randomUUID needs a secure context; fall back when served over plain http.
  const b = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/** Plain text of an HTML fragment, with a break between blocks so words don't run together. */
export function htmlToText(html: string): string {
  const spaced = html.replace(/<\/(p|h[1-6]|li|td|th|tr|blockquote)>/g, '$&\n')
  return (new DOMParser().parseFromString(spaced, 'text/html').body.textContent ?? '').trim()
}

export function countWords(text: string): number {
  const t = text.trim()
  return t ? t.split(/\s+/).length : 0
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function shortDate(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric',
  })
}

export function safeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned.slice(0, 80) || 'Untitled'
}

/** Save a file: the share sheet on phones and tablets, a normal download elsewhere. */
export async function saveFile(blob: Blob, filename: string): Promise<void> {
  const touch = window.matchMedia('(pointer: coarse)').matches
  if (touch && typeof navigator.canShare === 'function') {
    const file = new File([blob], filename, { type: blob.type })
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] })
        return
      } catch (err) {
        if ((err as DOMException).name === 'AbortError') return
        // Otherwise fall through to a plain download.
      }
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.style.display = 'none'
    input.onchange = () => {
      resolve(Array.from(input.files ?? []))
      input.remove()
    }
    input.addEventListener('cancel', () => {
      resolve([])
      input.remove()
    })
    document.body.appendChild(input)
    input.click()
  })
}

export const NARROW = '(max-width: 860px)'

export function isNarrow(): boolean {
  return window.matchMedia(NARROW).matches
}

/** True on phones and narrow windows, where the side panels slide over the page. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(isNarrow)
  useEffect(() => {
    const media = window.matchMedia(NARROW)
    const onChange = () => setNarrow(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return narrow
}

/** What the signed-out demo may read of the device's own choices: how the app looks, nothing about any account. */
const DEMO_READS = new Set(['folio.theme', 'folio.accent', 'folio.sort', 'folio.collapsed', 'folio.outline', 'folio.pages'])

/** useState that remembers its value in localStorage. In the demo it reads the look of the app, and never writes. */
export function useLocalState<T>(key: string, initial: T | (() => T)) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = inDemo() && !DEMO_READS.has(key) ? null : localStorage.getItem(key)
      if (raw != null) return JSON.parse(raw) as T
    } catch {
      // Unreadable storage just means we start from the default.
    }
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })
  useEffect(() => {
    if (inDemo()) return
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // Private windows may refuse writes; the preference is simply not kept.
    }
  }, [key, value])
  return [value, setValue] as const
}

export function useLatest<T>(value: T) {
  const ref = useRef(value)
  ref.current = value
  return ref
}

/** A callback with a stable identity that always calls the newest version. */
export function useEvent<A extends unknown[], R>(fn: (...args: A) => R) {
  const ref = useLatest(fn)
  return useCallback((...args: A) => ref.current(...args), [ref])
}
