import type { JSONContent } from '@tiptap/core'
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Tab,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type IParagraphOptions,
  type IRunOptions,
  type ParagraphChild,
} from 'docx'
import { FONTS } from '../editor/extensions'
import { loadImage } from '../editor/images'
import type { ExtraPicture } from '../ink/export'

type Block = Paragraph | Table
type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type RunOptions = Mutable<IRunOptions>
type ParaOptions = Mutable<IParagraphOptions>

interface Picture {
  data: Uint8Array
  type: 'png' | 'jpg' | 'gif'
  width: number
  height: number
}

interface ListState {
  kind: 'bullet' | 'ordered' | 'task'
  level: number
  /** Numbered lists restart by using a fresh numbering instance. */
  instance: number
}

interface Context {
  list: ListState | null
  quote: boolean
  pictures: Map<string, Picture>
  counter: { next: number }
}

// A4 with 2.54 cm margins, in twentieths of a point.
const PAGE_WIDTH = 11906
const PAGE_HEIGHT = 16838
const MARGIN = 1440
const TEXT_WIDTH = PAGE_WIDTH - MARGIN * 2
const TEXT_WIDTH_PX = Math.round((TEXT_WIDTH / 1440) * 96)
const LEVELS = 6

function hex(color: unknown): string | undefined {
  if (typeof color !== 'string') return undefined
  const c = color.trim()
  const long = /^#([0-9a-f]{6})$/i.exec(c)
  if (long) return long[1].toUpperCase()
  const short = /^#([0-9a-f]{3})$/i.exec(c)
  if (short) return short[1].replace(/./g, (ch) => ch + ch).toUpperCase()
  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(c)
  if (rgb) {
    return rgb
      .slice(1, 4)
      .map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  }
  return undefined
}

function wordFont(css: unknown): string | undefined {
  if (typeof css !== 'string') return undefined
  const known = FONTS.find((f) => f.css === css)
  if (known) return known.word
  const first = css.split(',')[0].replace(/["']/g, '').trim()
  return first || undefined
}

/** "14pt" or "18px" to Word's half-points. */
function halfPoints(size: unknown): number | undefined {
  if (typeof size !== 'string') return undefined
  const m = /^([\d.]+)\s*(pt|px)?$/i.exec(size.trim())
  if (!m) return undefined
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return undefined
  const pt = m[2]?.toLowerCase() === 'px' ? n * 0.75 : n
  return Math.round(pt * 2)
}

function alignment(value: unknown) {
  switch (value) {
    case 'center':
      return AlignmentType.CENTER
    case 'right':
      return AlignmentType.RIGHT
    case 'justify':
      return AlignmentType.JUSTIFIED
    default:
      return undefined
  }
}

function shade(fill: string) {
  return { type: ShadingType.CLEAR, color: 'auto', fill }
}

/** Split on tab characters so Word gets real tabs. */
function textChildren(text: string): (string | Tab)[] {
  const parts = text.split('\t')
  const out: (string | Tab)[] = []
  parts.forEach((part, i) => {
    if (i > 0) out.push(new Tab())
    if (part) out.push(part)
  })
  return out
}

function inline(nodes: JSONContent[] | undefined, base: RunOptions = {}): ParagraphChild[] {
  const out: ParagraphChild[] = []
  for (const node of nodes ?? []) {
    if (node.type === 'hardBreak') {
      out.push(new TextRun({ ...base, break: 1 }))
      continue
    }
    if (node.type === 'mathInline') {
      // Word has its own equation format; the formula is written out as typed.
      out.push(new TextRun({ ...base, text: String(node.attrs?.tex ?? ''), font: 'Cambria Math', italics: true }))
      continue
    }
    if (node.type !== 'text' || !node.text) continue

    const opts: RunOptions = { ...base }
    let href: string | null = null
    for (const mark of node.marks ?? []) {
      const attrs = mark.attrs ?? {}
      switch (mark.type) {
        case 'bold':
          opts.bold = true
          break
        case 'italic':
          opts.italics = true
          break
        case 'underline':
          opts.underline = {}
          break
        case 'strike':
          opts.strike = true
          break
        case 'superscript':
          opts.superScript = true
          break
        case 'subscript':
          opts.subScript = true
          break
        case 'code':
          opts.font = 'Courier New'
          opts.shading = shade('F1F1EE')
          break
        case 'highlight':
          opts.shading = shade(hex(attrs.color) ?? 'FFF3A3')
          break
        case 'textStyle': {
          const color = hex(attrs.color)
          const font = wordFont(attrs.fontFamily)
          const size = halfPoints(attrs.fontSize)
          if (color) opts.color = color
          if (font) opts.font = font
          if (size) opts.size = size
          break
        }
        case 'link':
          if (typeof attrs.href === 'string') href = attrs.href
          break
      }
    }

    const children = textChildren(node.text)
    if (href) {
      out.push(
        new ExternalHyperlink({
          link: href,
          children: [new TextRun({ ...opts, children, style: 'Hyperlink' })],
        }),
      )
    } else {
      out.push(new TextRun({ ...opts, children }))
    }
  }
  return out
}

/** Paragraph settings that come from where the paragraph sits (a list, a quote). */
function placement(ctx: Context, first: boolean): ParaOptions {
  const opts: ParaOptions = {}
  if (ctx.list) {
    const { kind, level, instance } = ctx.list
    const left = 720 * (level + 1)
    if (kind === 'task' || !first) {
      opts.indent = { left }
    } else {
      opts.numbering = {
        reference: kind,
        level: Math.min(level, LEVELS - 1),
        instance,
      }
    }
    opts.spacing = { after: 60 }
  } else if (ctx.quote) {
    opts.indent = { left: 480 }
  }
  if (ctx.quote) {
    opts.border = { left: { style: BorderStyle.SINGLE, size: 18, color: 'CFCDC6', space: 12 } }
  }
  return opts
}

function listItems(node: JSONContent, ctx: Context): Block[] {
  const kind: ListState['kind'] =
    node.type === 'orderedList' ? 'ordered' : node.type === 'taskList' ? 'task' : 'bullet'
  const parent = ctx.list
  const level = parent ? parent.level + 1 : 0
  // Nested numbered lists continue their parent's instance; anything else starts afresh.
  const instance = kind === 'ordered' && parent?.kind === 'ordered' ? parent.instance : ctx.counter.next++
  const out: Block[] = []

  for (const item of node.content ?? []) {
    const inner: Context = { ...ctx, list: { kind, level, instance } }
    let first = true
    for (const child of item.content ?? []) {
      if (child.type === 'paragraph' || child.type === 'heading') {
        const runs = inline(child.content)
        if (kind === 'task' && first) {
          runs.unshift(new TextRun({ text: item.attrs?.checked ? '☑  ' : '☐  ' }))
        }
        out.push(
          new Paragraph({
            ...placement(inner, first),
            alignment: alignment(child.attrs?.textAlign),
            children: runs,
          }),
        )
        first = false
      } else {
        out.push(...blocks([child], inner))
      }
    }
  }
  return out
}

function table(node: JSONContent, ctx: Context): Table {
  const rows = node.content ?? []
  const columns = Math.max(
    1,
    ...rows.map((row) => (row.content ?? []).reduce((n, cell) => n + (Number(cell.attrs?.colspan) || 1), 0)),
  )
  const colWidth = Math.floor(TEXT_WIDTH / columns)
  const cellCtx: Context = { ...ctx, list: null, quote: false }

  return new Table({
    width: { size: colWidth * columns, type: WidthType.DXA },
    columnWidths: Array.from({ length: columns }, () => colWidth),
    rows: rows.map(
      (row) =>
        new TableRow({
          children: (row.content ?? []).map((cell) => {
            const span = Number(cell.attrs?.colspan) || 1
            const header = cell.type === 'tableHeader'
            const content = header ? bolded(cell.content) : cell.content
            const children = blocks(content ?? [], cellCtx)
            return new TableCell({
              children: children.length ? children : [new Paragraph({})],
              columnSpan: span,
              rowSpan: Number(cell.attrs?.rowspan) || 1,
              width: { size: colWidth * span, type: WidthType.DXA },
              shading: header ? shade('F1F1EE') : undefined,
              margins: { top: 80, bottom: 80, left: 110, right: 110 },
            })
          }),
        }),
    ),
  })
}

/** Header cells are bold in the editor through CSS, so make it explicit for Word. */
function bolded(nodes: JSONContent[] | undefined): JSONContent[] | undefined {
  return nodes?.map((node) => {
    if (node.type === 'text') {
      return { ...node, marks: [...(node.marks ?? []), { type: 'bold' }] }
    }
    return node.content ? { ...node, content: bolded(node.content) } : node
  })
}

function picture(node: JSONContent, ctx: Context): Paragraph {
  const pic = ctx.pictures.get(String(node.attrs?.src ?? ''))
  if (!pic) {
    return new Paragraph({ children: [new TextRun({ text: '[image]', color: '8A8983', italics: true })] })
  }
  const pct = /^([\d.]+)%$/.exec(String(node.attrs?.width ?? ''))
  let width = pct ? (TEXT_WIDTH_PX * Number(pct[1])) / 100 : Math.min(pic.width, TEXT_WIDTH_PX)
  width = Math.max(16, Math.min(width, TEXT_WIDTH_PX))
  const height = Math.max(1, Math.round((width * pic.height) / pic.width))
  return new Paragraph({
    ...placement(ctx, false),
    alignment: alignment(node.attrs?.align),
    children: [
      new ImageRun({
        type: pic.type,
        data: pic.data,
        transformation: { width: Math.round(width), height },
      }),
    ],
  })
}

function extraPicture(extra: ExtraPicture, pictures: Map<string, Picture>): Block[] {
  const pic = pictures.get(extra.src)
  if (!pic) return []
  const width = Math.max(8, Math.min(extra.w, TEXT_WIDTH_PX))
  const height = Math.max(1, Math.round((width * extra.h) / extra.w))
  return [
    new Paragraph({
      children: [new ImageRun({ type: pic.type, data: pic.data, transformation: { width: Math.round(width), height } })],
    }),
  ]
}

function blocks(nodes: JSONContent[], ctx: Context): Block[] {
  const out: Block[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph':
        out.push(
          new Paragraph({
            ...placement(ctx, false),
            alignment: alignment(node.attrs?.textAlign),
            children: inline(node.content),
          }),
        )
        break
      case 'heading': {
        const level = Number(node.attrs?.level) || 1
        out.push(
          new Paragraph({
            ...placement(ctx, false),
            heading:
              level === 1 ? HeadingLevel.HEADING_1 : level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3,
            alignment: alignment(node.attrs?.textAlign),
            children: inline(node.content),
          }),
        )
        break
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        out.push(...listItems(node, ctx))
        break
      case 'blockquote':
        out.push(...blocks(node.content ?? [], { ...ctx, quote: true }))
        break
      case 'codeBlock': {
        const text = (node.content ?? []).map((n) => n.text ?? '').join('')
        for (const line of text.split('\n')) {
          out.push(
            new Paragraph({
              ...placement(ctx, false),
              shading: shade('F5F5F2'),
              spacing: { after: 0, line: 276 },
              children: [new TextRun({ children: textChildren(line), font: 'Courier New', size: 20 })],
            }),
          )
        }
        out.push(new Paragraph({ spacing: { after: 0 } }))
        break
      }
      case 'horizontalRule':
        out.push(
          new Paragraph({
            border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CFCDC6', space: 1 } },
          }),
        )
        break
      case 'image':
        out.push(picture(node, ctx))
        break
      case 'mathBlock':
        out.push(
          new Paragraph({
            ...placement(ctx, false),
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: String(node.attrs?.tex ?? ''), font: 'Cambria Math', italics: true })],
          }),
        )
        break
      case 'table':
        out.push(table(node, ctx))
        // Word needs a paragraph between a table and whatever follows it.
        out.push(new Paragraph({ spacing: { after: 0 } }))
        break
      default:
        if (node.content) out.push(...blocks(node.content, ctx))
    }
  }
  return out
}

function collectImages(node: JSONContent, found: Set<string>) {
  if (node.type === 'image' && typeof node.attrs?.src === 'string') found.add(node.attrs.src)
  node.content?.forEach((child) => collectImages(child, found))
}

function bytesFromDataUrl(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function loadPicture(src: string): Promise<Picture | null> {
  try {
    const img = await loadImage(src)
    const width = img.naturalWidth || 1
    const height = img.naturalHeight || 1
    const mime = /^data:(image\/[a-z+.-]+);base64,/i.exec(src)?.[1].toLowerCase()
    if (mime === 'image/png') return { data: bytesFromDataUrl(src), type: 'png', width, height }
    if (mime === 'image/jpeg') return { data: bytesFromDataUrl(src), type: 'jpg', width, height }
    if (mime === 'image/gif') return { data: bytesFromDataUrl(src), type: 'gif', width, height }
    // Anything else (WebP, SVG, a web address) is redrawn as PNG, which Word understands.
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')!.drawImage(img, 0, 0)
    return { data: bytesFromDataUrl(canvas.toDataURL('image/png')), type: 'png', width, height }
  } catch {
    return null
  }
}

function numbering() {
  const bullets = ['•', '◦', '▪']
  const indent = (level: number) => ({ left: 720 * (level + 1), hanging: 360 })
  return {
    config: [
      {
        reference: 'bullet',
        levels: Array.from({ length: LEVELS }, (_, level) => ({
          level,
          format: LevelFormat.BULLET,
          text: bullets[level % bullets.length],
          alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: indent(level) } },
        })),
      },
      {
        reference: 'ordered',
        levels: Array.from({ length: LEVELS }, (_, level) => ({
          level,
          format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3],
          text: `%${level + 1}.`,
          alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: indent(level) } },
        })),
      },
    ],
  }
}

/**
 * `extras` are pictures that are not part of the text itself (handwriting and
 * freely placed pictures); each is put after the block it belongs with.
 */
export async function exportDocx(
  title: string,
  doc: JSONContent,
  extras: ExtraPicture[] = [],
  titleAlign?: string,
): Promise<Blob> {
  const sources = new Set<string>()
  collectImages(doc, sources)
  for (const extra of extras) sources.add(extra.src)
  const pictures = new Map<string, Picture>()
  await Promise.all(
    [...sources].map(async (src) => {
      const pic = await loadPicture(src)
      if (pic) pictures.set(src, pic)
    }),
  )

  const ctx: Context = { list: null, quote: false, pictures, counter: { next: 1 } }
  const extrasAfter = (index: number): Block[] =>
    extras.filter((extra) => extra.after === index).flatMap((extra) => extraPicture(extra, pictures))
  const body: Block[] = extrasAfter(-1)
  ;(doc.content ?? []).forEach((node, index) => {
    body.push(...blocks([node], ctx), ...extrasAfter(index))
  })
  const heading = (size: number, before: number) => ({
    run: { size, bold: true, color: '1D1D1B' },
    paragraph: { spacing: { before, after: 100 } },
  })

  const file = new Document({
    creator: 'Notes',
    title,
    styles: {
      default: {
        document: {
          run: { font: 'Calibri', size: 24 },
          paragraph: { spacing: { after: 140, line: 312 } },
        },
        title: {
          run: { size: 52, bold: true, color: '1D1D1B' },
          paragraph: { spacing: { after: 240 } },
        },
        heading1: heading(40, 360),
        heading2: heading(32, 300),
        heading3: heading(26, 240),
      },
    },
    numbering: numbering(),
    sections: [
      {
        properties: {
          page: {
            size: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
            margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
          },
        },
        children: [
          new Paragraph({ heading: HeadingLevel.TITLE, alignment: alignment(titleAlign), children: [new TextRun(title)] }),
          ...body,
        ],
      },
    ],
  })

  return Packer.toBlob(file)
}
