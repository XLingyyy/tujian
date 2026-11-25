function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片读不出来'))
    img.src = src
  })
}

/** Resize to fit `max` px on the long side and encode as JPEG data URL. EXIF orientation is applied by the browser. */
export async function toJpeg(file: Blob, max: number, quality: number): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = await loadImage(url)
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.round(img.naturalWidth * scale)
    const h = Math.round(img.naturalHeight * scale)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    // JPEG has no alpha: without this, a transparent PNG / WebP turns black, black line art vanishes (复核 R13)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', quality)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Placeholder "photo" for mock mode / no-camera demos. */
export function placeholderPhoto(label: string): string {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 480
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#e9e1d3'
  ctx.fillRect(0, 0, 640, 480)
  ctx.fillStyle = '#8a8378'
  ctx.font = '600 64px "PingFang SC","Microsoft YaHei",sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, 320, 240)
  return canvas.toDataURL('image/jpeg', 0.8)
}
