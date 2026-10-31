// Copies the data files the PDF reader fetches on demand (fonts, character maps,
// image decoders) from its package into public/pdfjs, where the app can load them.
import { cp, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const from = path.join(root, 'node_modules', 'pdfjs-dist')
const to = path.join(root, 'public', 'pdfjs')

await rm(to, { recursive: true, force: true })
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  await cp(path.join(from, dir), path.join(to, dir), { recursive: true })
}
