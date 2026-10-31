function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not read that image.'))
    img.src = src
  })
}

/**
 * Turn a picked, pasted or dropped image into a data URL stored inside the note.
 * Large photos are scaled down so notes stay small and quick to open.
 */
export async function imageFileToDataUrl(file: File, maxSide = 1600): Promise<string> {
  const original = await readAsDataUrl(file)
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return original

  const img = await loadImage(original)
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
  const light = file.type === 'image/png' || file.type === 'image/jpeg'
  if (scale === 1 && light && file.size < 500_000) return original

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return original

  const render = (type: 'image/png' | 'image/jpeg') => {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (type === 'image/jpeg') {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL(type, 0.86)
  }

  // Screenshots stay crisp as PNG unless that would be very large.
  if (file.type === 'image/png') {
    const png = render('image/png')
    if (png.length < 1_400_000) return png
  }
  return render('image/jpeg')
}

export function imageFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter((f) => f.type.startsWith('image/'))
}
