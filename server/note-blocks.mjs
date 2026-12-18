/**
 * A note as plain blocks, for Tidal to pass on (see tidal-inbound.mjs):
 *   { type: 'heading', level, text }   { type: 'para', text, keyFact? }   { type: 'bullet', text, depth, keyFact? }
 *   { type: 'image', src, caption?, keyFact? }
 * Headings stay headings; paragraphs, quotes, code and equations become paras; every item of a bullet, numbered or task
 * list becomes a bullet with its depth (0 to 6); a table becomes one para per row, its cells joined by " | ". Text is
 * plain (marks dropped) and cut at 4000 characters; a block with no text is left out. A line with the keyFact mark on any
 * of its words is a key fact, as is a picture with the keyFact attribute.
 *
 * A note is the editor's JSON, or an HTML string for a document imported and not yet opened. The HTML is read into the
 * same shape first (headings, p, lists, quotes, pre, tables, img), so both come out alike.
 *
 * At most 2000 blocks a note; the rest are left out. An HTML note is read up to its first 2 MB.
 *
 * noteBlocks never touches the disk: a picture comes out with the src the note gives it. withPictures then turns
 * "asset:<id>" pictures into data URLs from the account's own pictures, at most 40 and 12 MB of them a note, and drops
 * pictures from other sites.
 */
import fsp from 'node:fs/promises'

export const MAX_TEXT = 4000
export const MAX_CAPTION = 300
export const MAX_DEPTH = 6
export const MAX_IMAGES = 40
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024
// The most lines the receiving side keeps of a note; a longer note is sent up to here, the rest left out.
export const MAX_BLOCKS = 2000
// Notes come from devices, so a shape nested deeper than any real note is not walked.
const MAX_NESTING = 200

const ASSET = /^asset:([a-f0-9]{40})$/
const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/
// The picture types the receiving side accepts.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const LISTS = new Set(['bulletList', 'orderedList', 'taskList'])
// Blocks whose words are a line of their own (a list item's own lines, a table cell's).
const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'codeBlock'])
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const childrenOf = (node) => (Array.isArray(node?.content) ? node.content.filter(isObject) : [])

/** At most `max` characters, never splitting a pair that makes one character. */
function cut(text, max) {
  if (text.length <= max) return text
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max
  return text.slice(0, end)
}

const plain = (text) => cut(text.replace(/\s+/g, ' ').trim(), MAX_TEXT)
const code = (text) => cut(text.replace(/\r\n?/g, '\n').replace(/^\s*\n|\s+$/g, ''), MAX_TEXT)

/** The words of an inline run and whether any of them carry the keyFact mark. */
function inlineOf(nodes, into = { text: '', keyFact: false }, nesting = 0) {
  if (nesting > MAX_NESTING) return into
  for (const node of nodes) {
    if (node.type === 'text' && typeof node.text === 'string') {
      into.text += node.text
      if (Array.isArray(node.marks) && node.marks.some((m) => m?.type === 'keyFact') && node.text.trim()) into.keyFact = true
    } else if (node.type === 'hardBreak') {
      into.text += '\n'
    } else if (node.type === 'mathInline') {
      into.text += typeof node.attrs?.tex === 'string' ? node.attrs.tex : ''
    } else {
      inlineOf(childrenOf(node), into, nesting + 1)
    }
  }
  return into
}

/** Every text block's words inside `node`, joined by spaces (a table cell, a list item's own lines). */
function wordsIn(nodes, into = { text: '', keyFact: false }, nesting = 0) {
  if (nesting > MAX_NESTING) return into
  for (const node of nodes) {
    if (node.type === 'image') continue
    if (node.type === 'mathBlock') {
      into.text += ` ${typeof node.attrs?.tex === 'string' ? node.attrs.tex : ''}`
      continue
    }
    if (TEXT_BLOCKS.has(node.type)) {
      const run = inlineOf(childrenOf(node))
      into.text += ` ${run.text}`
      into.keyFact ||= run.keyFact
      continue
    }
    wordsIn(childrenOf(node), into, nesting + 1)
  }
  return into
}

function imageBlock(node) {
  const src = typeof node.attrs?.src === 'string' ? node.attrs.src : ''
  const block = { type: 'image', src }
  const words = [node.attrs?.alt, node.attrs?.title].find((v) => typeof v === 'string' && v.trim())
  if (words) block.caption = cut(words.replace(/\s+/g, ' ').trim(), MAX_CAPTION)
  if (node.attrs?.keyFact) block.keyFact = true
  return block
}

/** Pictures anywhere inside `nodes`, in order. */
function imagesIn(nodes, out, nesting = 0) {
  if (nesting > MAX_NESTING) return
  for (const node of nodes) {
    if (node.type === 'image') out.push(imageBlock(node))
    else imagesIn(childrenOf(node), out, nesting + 1)
  }
}

function push(out, block) {
  if (out.length >= MAX_BLOCKS) return
  if (block.type !== 'image' && !block.text) return
  if (block.type === 'image' && !block.src) return
  out.push(block)
}

const para = (run) => ({ type: 'para', text: plain(run.text), ...(run.keyFact ? { keyFact: true } : {}) })

function walk(nodes, out, depth, nesting) {
  if (nesting > MAX_NESTING) return
  for (const node of nodes) {
    if (out.length >= MAX_BLOCKS) return
    switch (node.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Math.trunc(Number(node.attrs?.level)) || 1))
        push(out, { type: 'heading', level, text: plain(inlineOf(childrenOf(node)).text) })
        break
      }
      case 'paragraph':
        push(out, para(inlineOf(childrenOf(node))))
        break
      case 'codeBlock': {
        const run = inlineOf(childrenOf(node))
        push(out, { type: 'para', text: code(run.text), ...(run.keyFact ? { keyFact: true } : {}) })
        break
      }
      case 'mathBlock':
        push(out, { type: 'para', text: plain(typeof node.attrs?.tex === 'string' ? node.attrs.tex : '') })
        break
      case 'image':
        push(out, imageBlock(node))
        break
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        for (const item of childrenOf(node)) listItem(item, out, depth + 1, nesting + 1)
        break
      case 'table':
        for (const row of rowsOf(node)) tableRow(row, out)
        break
      case 'horizontalRule':
        break
      default:
        // A quote, and any container the editor may add later: what is inside counts.
        walk(childrenOf(node), out, depth, nesting + 1)
    }
  }
}

/** One list item: its own lines make one bullet, then its nested lists one level deeper, then anything else inside. */
function listItem(item, out, depth, nesting) {
  if (nesting > MAX_NESTING) return
  const parts = childrenOf(item)
  const own = parts.filter((p) => TEXT_BLOCKS.has(p.type))
  const run = wordsIn(own)
  push(out, { type: 'bullet', text: plain(run.text), depth: Math.min(MAX_DEPTH, Math.max(0, depth)), ...(run.keyFact ? { keyFact: true } : {}) })
  for (const part of parts) {
    if (TEXT_BLOCKS.has(part.type)) continue
    if (LISTS.has(part.type)) walk([part], out, depth, nesting + 1)
    else if (part.type === 'listItem' || part.type === 'taskItem') listItem(part, out, depth + 1, nesting + 1)
    else walk([part], out, depth, nesting + 1)
  }
}

function rowsOf(table, nesting = 0) {
  const rows = []
  if (nesting > MAX_NESTING) return rows
  for (const child of childrenOf(table)) {
    if (child.type === 'tableRow') rows.push(child)
    else rows.push(...rowsOf(child, nesting + 1))
  }
  return rows
}

function tableRow(row, out) {
  const cells = []
  let keyFact = false
  const pictures = []
  for (const cell of childrenOf(row)) {
    const run = wordsIn(childrenOf(cell))
    const text = plain(run.text)
    if (text) cells.push(text)
    keyFact ||= run.keyFact
    imagesIn(childrenOf(cell), pictures)
  }
  push(out, { type: 'para', text: cut(cells.join(' | '), MAX_TEXT), ...(keyFact ? { keyFact: true } : {}) })
  for (const picture of pictures) push(out, picture)
}

/* ---------- HTML ---------- */

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
const SKIP = new Set(['script', 'style', 'head', 'title', 'template', 'noscript', 'svg', 'math', 'button', 'select', 'textarea'])
const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'dd', 'details', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'html', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
])
// Opening one of these ends an open <p>, as a browser does.
const ENDS_P = new Set([...BLOCK].filter((t) => !['li', 'td', 'th', 'tr', 'tbody', 'thead', 'tfoot', 'dd', 'dt'].includes(t)))

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', lsquo: '\u2018',
  rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', bull: '\u2022', middot: '\u00b7', times: '\u00d7', divide: '\u00f7',
  deg: '\u00b0', pound: '\u00a3', euro: '\u20ac', copy: '\u00a9',
}

function decode(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (all, name) => {
    if (name[0] === '#') {
      const n = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all
    }
    return NAMED[name.toLowerCase()] ?? all
  })
}

// Each pattern is tried at one "<" only (sticky), and none can run past the next "<", so a tag that never closes costs
// its own length once, never the rest of the note again.
const OPEN = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"<]*"|'[^'<]*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y
const CLOSE = /<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/y
const DECLARATION = /<[!?][^<>]*>/y
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"<]*)"|'([^'<]*)'|([^\s"'=<>`]+)))?/g
// The first 2 MB of an imported note are read; a document that long has more than a test can use.
export const MAX_HTML = 2 * 1024 * 1024
// Elements nested deeper than this are read as if they were siblings, so closing a tag never walks a long chain.
const MAX_OPEN = 256
const STOP_P = new Set(['li', 'td', 'th', 'blockquote', 'div'])
const STOP_LI = new Set(['ul', 'ol'])
const STOP_TR = new Set(['table'])
const STOP_CELL = new Set(['tr', 'table'])
const NO_STOP = new Set()
// How each skipped element ends, found without lower-casing the note.
const SKIP_END = new Map([...SKIP].map((tag) => [tag, new RegExp(`</${tag}(?![a-z0-9-])`, 'gi')]))

function attrsOf(text) {
  const attrs = {}
  for (const m of text.matchAll(ATTR)) attrs[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '')
  return attrs
}

/** At most MAX_HTML characters, ending at a tag's end so the last tag read is whole. */
function capped(html) {
  if (html.length <= MAX_HTML) return html
  const end = html.lastIndexOf('>', MAX_HTML - 1)
  return end === -1 ? '' : html.slice(0, end + 1)
}

/** A forgiving read of HTML into { tag, attrs, children } and { text } nodes, in time that grows with its length. */
export function parseHtml(source) {
  const html = capped(String(source))
  const root = { tag: '#root', attrs: {}, children: [] }
  const stack = [root]
  const top = () => stack[stack.length - 1]
  const popTo = (tag, stopAt = NO_STOP) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stopAt.has(stack[i].tag)) return
      if (stack[i].tag === tag) {
        stack.length = i
        return
      }
    }
  }
  const tryAt = (pattern, at) => {
    pattern.lastIndex = at
    return pattern.exec(html)
  }
  // Words not yet added run from `text` to the "<" being looked at.
  let text = 0
  const words = (to) => {
    if (to > text) top().children.push({ text: decode(html.slice(text, to)) })
  }
  let from = 0
  for (;;) {
    const lt = html.indexOf('<', from)
    if (lt === -1) break
    if (html.startsWith('<!--', lt)) {
      words(lt)
      // A comment that never ends takes the rest of the note, as in a browser.
      const end = html.indexOf('-->', lt + 4)
      text = from = end === -1 ? html.length : end + 3
      continue
    }
    const close = tryAt(CLOSE, lt)
    if (close) {
      words(lt)
      popTo(close[1].toLowerCase())
      text = from = CLOSE.lastIndex
      continue
    }
    const declaration = tryAt(DECLARATION, lt)
    if (declaration) {
      words(lt)
      text = from = DECLARATION.lastIndex
      continue
    }
    const open = tryAt(OPEN, lt)
    if (!open) {
      // A "<" that starts no tag is part of the words.
      from = lt + 1
      continue
    }
    words(lt)
    const at = OPEN.lastIndex
    const tag = open[1].toLowerCase()
    if (SKIP.has(tag)) {
      // What is inside is not part of the note's words; one that never ends takes the rest of the note.
      const ending = SKIP_END.get(tag)
      ending.lastIndex = at
      const found = ending.exec(html)
      const gt = found ? html.indexOf('>', found.index) : -1
      text = from = gt === -1 ? html.length : gt + 1
      continue
    }
    if (ENDS_P.has(tag)) popTo('p', STOP_P)
    if (tag === 'li') popTo('li', STOP_LI)
    if (tag === 'tr') popTo('tr', STOP_TR)
    if (tag === 'td' || tag === 'th') {
      popTo('td', STOP_CELL)
      popTo('th', STOP_CELL)
    }
    const el = { tag, attrs: attrsOf(open[2] ?? ''), children: [] }
    top().children.push(el)
    if (!VOID.has(tag) && !open[3] && stack.length < MAX_OPEN) stack.push(el)
    text = from = at
  }
  words(html.length)
  return root
}

/** The text of an element as it stands, for <pre>. */
function rawText(el, nesting = 0) {
  if (nesting > MAX_NESTING) return ''
  return el.children.map((c) => (c.text !== undefined ? c.text : c.tag === 'br' ? '\n' : rawText(c, nesting + 1))).join('')
}

/**
 * Element children as editor-JSON blocks. Loose words and inline elements are gathered into a `wrap` block (a paragraph,
 * or the heading being read); a picture or a block inside splits them.
 */
function blocksOfHtml(children, nesting = 0, wrap = { type: 'paragraph' }) {
  const out = []
  if (nesting > MAX_NESTING) return out
  let run = []
  const flush = () => {
    if (run.length) out.push({ ...wrap, content: run })
    run = []
  }
  const inline = (nodes, marks, level) => {
    if (level > MAX_NESTING) return
    for (const node of nodes) {
      if (node.text !== undefined) {
        if (node.text) run.push(marks.length ? { type: 'text', text: node.text, marks } : { type: 'text', text: node.text })
      } else if (node.tag === 'br') {
        run.push({ type: 'hardBreak' })
      } else if (node.tag === 'img') {
        flush()
        out.push(imageOfHtml(node))
      } else if (BLOCK.has(node.tag)) {
        flush()
        out.push(...blockOfHtml(node, level + 1))
      } else if (!SKIP.has(node.tag)) {
        // Only the key fact mark is kept; bold and the rest are not key facts.
        const keyFact = node.tag === 'span' && 'data-key-fact' in node.attrs
        inline(node.children, keyFact && !marks.length ? [{ type: 'keyFact' }] : marks, level + 1)
      }
    }
  }
  inline(children, [], nesting)
  flush()
  return out
}

function imageOfHtml(el) {
  const attrs = { src: el.attrs.src ?? '' }
  if (el.attrs.alt) attrs.alt = el.attrs.alt
  if (el.attrs.title) attrs.title = el.attrs.title
  if ('data-key-fact' in el.attrs) attrs.keyFact = true
  return { type: 'image', attrs }
}

function listOfHtml(el, nesting) {
  const type = el.tag === 'ol' ? 'orderedList' : el.attrs['data-type'] === 'taskList' ? 'taskList' : 'bulletList'
  const items = []
  for (const child of el.children) {
    if (child.text !== undefined) {
      if (child.text.trim()) items.push({ type: 'listItem', content: blocksOfHtml([child], nesting + 1) })
    } else if (child.tag === 'li') {
      items.push({ type: 'listItem', content: blocksOfHtml(child.children, nesting + 1) })
    } else {
      // A list put straight inside a list belongs to the item before it, as an editor reads it.
      const blocks = blocksOfHtml([child], nesting + 1)
      const last = items[items.length - 1]
      if (last && (child.tag === 'ul' || child.tag === 'ol')) last.content.push(...blocks)
      else items.push({ type: 'listItem', content: blocks })
    }
  }
  return { type, content: items }
}

function rowsOfHtml(el, rows, nesting) {
  if (nesting > MAX_NESTING) return rows
  for (const child of el.children) {
    if (child.text !== undefined) continue
    if (child.tag === 'tr') {
      const cells = child.children
        .filter((c) => c.tag === 'td' || c.tag === 'th')
        .map((c) => ({ type: 'tableCell', content: blocksOfHtml(c.children, nesting + 1) }))
      rows.push({ type: 'tableRow', content: cells })
    } else if (child.tag !== 'table') {
      rowsOfHtml(child, rows, nesting + 1)
    }
  }
  return rows
}

function blockOfHtml(el, nesting) {
  if (nesting > MAX_NESTING) return []
  const heading = /^h([1-6])$/.exec(el.tag)
  if (heading) return blocksOfHtml(el.children, nesting + 1, { type: 'heading', attrs: { level: Number(heading[1]) } })
  switch (el.tag) {
    case 'p':
      return blocksOfHtml(el.children, nesting + 1)
    case 'ul':
    case 'ol':
      return [listOfHtml(el, nesting)]
    case 'li':
      return [{ type: 'bulletList', content: [{ type: 'listItem', content: blocksOfHtml(el.children, nesting + 1) }] }]
    case 'blockquote':
      return [{ type: 'blockquote', content: blocksOfHtml(el.children, nesting + 1) }]
    case 'pre':
      return [{ type: 'codeBlock', content: [{ type: 'text', text: rawText(el) }] }]
    case 'table':
      return [{ type: 'table', content: rowsOfHtml(el, [], nesting + 1) }]
    case 'hr':
      return []
    default:
      return blocksOfHtml(el.children, nesting + 1)
  }
}

/** An imported note's HTML as the editor's JSON (only what the blocks need). */
export function htmlToDoc(html) {
  return { type: 'doc', content: blocksOfHtml(parseHtml(html).children) }
}

/* ---------- The note ---------- */

/**
 * The note's blocks, with pictures as the note names them (see withPictures).
 * @param {unknown} content the note's `content`: editor JSON or an HTML string
 */
export function noteBlocks(content) {
  const doc = typeof content === 'string' ? htmlToDoc(content) : content
  if (!isObject(doc)) return []
  const out = []
  walk(doc.type === 'doc' || !doc.type ? childrenOf(doc) : [doc], out, -1, 0)
  return out
}

/** The note's headings in order, as { level, text }. */
export function noteHeadings(content) {
  return noteBlocks(content)
    .filter((b) => b.type === 'heading')
    .map(({ level, text }) => ({ level, text }))
}

/**
 * The blocks with each picture's src made a data URL: "asset:<id>" from the account's pictures (`assetFile(id)` is its
 * path, and "<path>.type" its type), or a data URL already in the note. The first 40 that fit in 12 MB stay; a picture
 * that is missing, is not a PNG, JPEG, GIF or WebP, comes from another site, or does not fit, is left out.
 *
 * @param {object[]} blocks from noteBlocks
 * @param {{ assetFile: (id: string) => string, maxImages?: number, maxBytes?: number }} options
 */
export async function withPictures(blocks, { assetFile, maxImages = MAX_IMAGES, maxBytes = MAX_IMAGE_BYTES }) {
  const out = []
  let count = 0
  let bytes = 0
  for (const block of blocks) {
    if (block.type !== 'image') {
      out.push(block)
      continue
    }
    if (count >= maxImages) continue
    const picture = await pictureOf(block.src, assetFile, maxBytes - bytes)
    if (!picture) continue
    count += 1
    bytes += picture.size
    out.push({ ...block, src: picture.src })
  }
  return out
}

/** { src, size } for a picture that fits in `room` bytes, or null. */
async function pictureOf(src, assetFile, room) {
  const inline = DATA_URL.exec(src)
  if (inline) {
    // An empty picture is never sent: the receiving side would refuse the whole note.
    const size = Buffer.byteLength(inline[2], 'base64')
    return size > 0 && size <= room ? { src, size } : null
  }
  const asset = ASSET.exec(src)
  if (!asset) return null
  const file = assetFile(asset[1])
  const stat = await fsp.stat(file).catch(() => null)
  if (!stat?.isFile() || stat.size === 0 || stat.size > room) return null
  const type = (await fsp.readFile(`${file}.type`, 'utf8').catch(() => '')).trim().toLowerCase()
  if (!IMAGE_TYPES.has(type)) return null
  const data = await fsp.readFile(file).catch(() => null)
  if (!data?.length || data.length > room) return null
  return { src: `data:${type};base64,${data.toString('base64')}`, size: data.length }
}
