// Draws the app icons (the folded note) straight to PNG files. No dependencies.
// Run: node scripts/make-icons.mjs
import { writeFileSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'

const BLUE = [47, 91, 215], PAGE = [255, 255, 255], SOFT = [201, 214, 246]

const inRound = (x, y, l, t, w, h, r) => {
  if (x < l || x > l + w || y < t || y > t + h) return false
  const cx = Math.min(Math.max(x, l + r), l + w - r), cy = Math.min(Math.max(y, t + r), t + h - r)
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
}

// Colour at a point of the 512 x 512 design, or null where transparent.
function colourAt(x, y, rounded) {
  if (rounded && !inRound(x, y, 0, 0, 512, 512, 112)) return null
  if (x >= 306 && y <= 178 && y >= x - 194 && y >= 112) return SOFT // the fold
  if (inRound(x, y, 150, 112, 222, 288, 16) && y >= x - 194) {
    const line = (ly, w) => inRound(x, y, 186, ly, w, 20, 10)
    return line(236, 150) || line(286, 150) || line(336, 96) ? SOFT : PAGE
  }
  return BLUE
}

function png(size, rounded) {
  const SS = 4, rows = []
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4) // filter byte 0, then RGBA
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const c = colourAt(((px + (sx + 0.5) / SS) * 512) / size, ((py + (sy + 0.5) / SS) * 512) / size, rounded)
        if (c) { r += c[0]; g += c[1]; b += c[2]; a++ }
      }
      const o = 1 + px * 4, n = SS * SS
      row[o] = a ? Math.round(r / a) : 0; row[o + 1] = a ? Math.round(g / a) : 0
      row[o + 2] = a ? Math.round(b / a) : 0; row[o + 3] = Math.round((a / n) * 255)
    }
    rows.push(row)
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

for (const [file, size, rounded] of [
  ['icon-192.png', 192, true], ['icon-512.png', 512, true],
  ['icon-maskable-512.png', 512, false], ['apple-touch-icon.png', 180, false],
]) writeFileSync(new URL(`../public/${file}`, import.meta.url), png(size, rounded))
console.log('icons written')
