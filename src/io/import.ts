import type { NewNote } from '../lib/library'
import { htmlToText } from '../lib/util'

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Read a Word or plain-text file into something a new note can be made from. */
export async function readDocument(file: File): Promise<Required<Pick<NewNote, 'title' | 'content' | 'text'>>> {
  const title = file.name.replace(/\.[^.]+$/, '')

  if (/\.docx$/i.test(file.name)) {
    const { default: mammoth } = await import('mammoth/mammoth.browser')
    const result = await mammoth.convertToHtml(
      { arrayBuffer: await file.arrayBuffer() },
      // Underline is dropped unless asked for.
      { styleMap: ['u => u'] },
    )
    return { title, content: result.value, text: htmlToText(result.value) }
  }

  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    // Each page becomes a picture with an empty line under it, ready to be written on or typed beside.
    const { pdfPages } = await import('./pdf')
    const pages = await pdfPages(file, () => {})
    const content = {
      type: 'doc',
      content: pages.flatMap((src) => [{ type: 'image', attrs: { src, width: '100%' } }, { type: 'paragraph' }]),
    }
    return { title, content, text: '' }
  }

  if (/\.(txt|md)$/i.test(file.name) || file.type.startsWith('text/')) {
    const text = await file.text()
    const html = text
      .split(/\r?\n/)
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join('')
    return { title, content: html, text }
  }

  throw new Error(`“${file.name}” is not a Word (.docx), PDF or text file.`)
}
