import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

/** Fonts, character maps and image decoders that some PDFs need, served alongside the app. */
const DATA = `${import.meta.env.BASE_URL}pdfjs/`
/** About twice the width of the text column, so pages stay sharp on dense screens and when zoomed. */
const PAGE_WIDTH = 1300
const MAX_PAGES = 400

/**
 * Turn each page of a PDF (lecture slides, a paper, a worksheet) into a
 * picture. The pictures go into the note like any others, so they can be
 * written on with the pen and have typed notes between them.
 */
export async function pdfPages(file: File, onProgress: (done: number, total: number) => void): Promise<string[]> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: `${DATA}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${DATA}standard_fonts/`,
    wasmUrl: `${DATA}wasm/`,
    iccUrl: `${DATA}iccs/`,
  })
  let doc: Awaited<typeof task.promise>
  try {
    doc = await task.promise
  } catch (err) {
    if ((err as Error)?.name === 'PasswordException') throw new Error('That PDF is locked with a password.')
    throw err
  }

  try {
    const total = Math.min(doc.numPages, MAX_PAGES)
    const pages: string[] = []
    const canvas = document.createElement('canvas')
    for (let number = 1; number <= total; number++) {
      const page = await doc.getPage(number)
      const natural = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(3, PAGE_WIDTH / natural.width) })
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      const ctx = canvas.getContext('2d', { alpha: false })
      if (!ctx) throw new Error('That PDF could not be drawn on this device.')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      // "print" draws straight through instead of a little per screen frame, so a long
      // document keeps going while the app is in the background.
      await page.render({ canvas, canvasContext: ctx, viewport, intent: 'print' }).promise
      pages.push(canvas.toDataURL('image/jpeg', 0.86))
      page.cleanup()
      onProgress(number, total)
    }
    return pages
  } finally {
    void task.destroy()
  }
}
