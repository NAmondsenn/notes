export interface Hsv {
  /** Hue in degrees, 0 to 360. */
  h: number
  /** Saturation, 0 to 1. */
  s: number
  /** Brightness, 0 to 1. */
  v: number
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const pair = (n: number) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${pair(r)}${pair(g)}${pair(b)}`
}

/** Read "#abc", "aabbcc" or "rgb(1, 2, 3)" as a six-digit lower-case hex colour. */
export function toHex(input: string | null | undefined): string | null {
  if (!input) return null
  const value = input.trim().toLowerCase()
  const long = /^#?([0-9a-f]{6})$/.exec(value)
  if (long) return `#${long[1]}`
  const short = /^#?([0-9a-f]{3})$/.exec(value)
  if (short) return `#${short[1].replace(/./g, (c) => c + c)}`
  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(value)
  if (rgb) return rgbToHex(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]))
  return null
}

export function hexToRgb(hex: string): [number, number, number] {
  const value = toHex(hex) ?? '#000000'
  return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as [number, number, number]
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255)
}

export function hexToHsv(hex: string): Hsv {
  const [r, g, b] = hexToRgb(hex).map((n) => n / 255)
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max ? d / max : 0, v: max }
}

/** How bright a colour looks, from 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((n) => {
    const c = n / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Whether dark text is unreadable on this colour, so light text should be used instead. */
export function isDark(color: string | null | undefined): boolean {
  const hex = toHex(color)
  return hex != null && luminance(hex) < 0.22
}

/** Darken a colour until white text on it is readable. Used for the app's accent colour. */
export function readableAccent(hex: string): string {
  const hsv = hexToHsv(hex)
  let out = toHex(hex) ?? '#2f5bd7'
  while (luminance(out) > 0.3 && hsv.v > 0.2) {
    hsv.v -= 0.04
    out = hsvToHex(hsv)
  }
  return out
}
