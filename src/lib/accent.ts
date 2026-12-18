import { readableAccent, toHex } from './color'

export const ACCENTS = [
  // The app icon's orange comes first and is what Notes starts in.
  { label: 'Orange', value: '#e8590c' },
  { label: 'Blue', value: '#2f5bd7' },
  { label: 'Indigo', value: '#5a48d6' },
  { label: 'Purple', value: '#8b3fcf' },
  { label: 'Pink', value: '#cf3682' },
  { label: 'Red', value: '#cf3a30' },
  { label: 'Green', value: '#1f8f4e' },
  { label: 'Teal', value: '#0b859f' },
  { label: 'Graphite', value: '#55565c' },
]

export const DEFAULT_ACCENT = ACCENTS[0].value

/**
 * Colour the app's buttons, selections and highlights. The stylesheet works
 * out the lighter and darker shades it needs from this one colour.
 * (`public/theme.js` does the same before the app starts, to avoid a flash.)
 */
export function applyAccent(color: string): string {
  const accent = readableAccent(toHex(color) ?? DEFAULT_ACCENT)
  document.documentElement.style.setProperty('--accent-base', accent)
  return accent
}
