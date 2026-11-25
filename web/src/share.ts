import qrcode from 'qrcode-generator'
import { matchLine, rarity, type SavedCard, type Tier } from './store.ts'

// The share image: one letter as a picture, for 知乎想法 / 朋友圈 (2026-11-24). Drawn on a canvas so it works in any
// webview, light theme always (it leaves the app). Loaded on demand: this module and the QR library are a separate chunk.
// Credit rules hold here too: the author (or 一位知乎用户), the source title, and a QR code to the original with its utm.

const W = 900
const PAD = 36 // page around the letter
const IN = 44 // inside the letter
const CW = W - 2 * PAD - 2 * IN // content width

const C = {
  page: '#f8f7f2',
  paper: '#fffdf7',
  ink: '#292b27',
  muted: '#777369',
  line: '#d9d5ca',
  seal: '#b5443a',
  tint: '#c9a35b',
}
const TIER: Record<Tier, { ink: string; bg: string }> = {
  gold: { ink: '#7b5714', bg: '#f6ecd6' },
  plain: { ink: '#6f5f7d', bg: '#efeaf2' },
  green: { ink: '#4c6a54', bg: '#e8eee6' },
  blue: { ink: '#41637f', bg: '#e6edf3' },
}
const SERIF = `'Songti SC', 'STSong', 'Noto Serif SC', 'Noto Serif CJK SC', 'Source Han Serif SC', SimSun, serif`
const SANS = `-apple-system, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif`

/** 160 characters at their densest line breaking fit in ~40 lines; past that is not data the server sends. */
const MAX_EXCERPT_LINES = 48

const pad3 = (n: number) => String(n).padStart(3, '0')
const dateOf = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

/** 刘看山 at the foot of the picture is decoration: if he is not there in this long, draw without him (复核 R11). */
const DECOR_MS = 2500

/**
 * Resolve to the image, or null when it failed, took longer than `timeoutMs` or the drawing was cancelled. Either
 * way the listeners and the timer go, and a pending load is stopped (src cleared).
 */
function loadImage(src: string, timeoutMs: number, signal?: AbortSignal) {
  return new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image()
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (v: HTMLImageElement | null) => {
      clearTimeout(timer)
      img.onload = img.onerror = null
      signal?.removeEventListener('abort', onAbort)
      if (!v) img.src = ''
      resolve(v)
    }
    const onAbort = () => done(null)
    if (signal?.aborted) return resolve(null)
    signal?.addEventListener('abort', onAbort)
    timer = setTimeout(() => done(null), timeoutMs)
    img.onload = () => done(img)
    img.onerror = () => done(null)
    img.src = src
  })
}

/** Never start a line with closing punctuation: it hangs on the previous line instead. */
const NO_START = new Set('，。、；：！？）」』”’》〉…—,.;:!?)]'.split(''))

/** Wrap CJK + latin text to `width`, honouring the text's own line breaks. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n/)) {
    if (!para.trim()) continue
    let line = ''
    for (const ch of Array.from(para)) {
      if (line && ctx.measureText(line + ch).width > width && !NO_START.has(ch)) {
        out.push(line)
        line = ch
      } else line += ch
    }
    if (line) out.push(line)
  }
  return out
}

/** Keep at most `max` lines; the last one ends in … when something was cut. */
function clamp(ctx: CanvasRenderingContext2D, lines: string[], max: number, width: number) {
  if (lines.length <= max) return { lines, cut: false }
  const kept = lines.slice(0, max)
  let last = kept[max - 1]
  while (last && ctx.measureText(last + '…').width > width) last = Array.from(last).slice(0, -1).join('')
  kept[max - 1] = last + '…'
  return { lines: kept, cut: true }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** The rarity stamp: perforated paper, the tier's colour, name and votes. Drawn on its own small canvas first,
 *  so punching the perforations does not punch through the photo underneath. */
function stamp(ctx: CanvasRenderingContext2D, x: number, y: number, tier: Tier, name: string, sub: string) {
  const w = 132
  const h = 156
  const r = 5
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const s = c.getContext('2d')!
  s.fillStyle = '#fffcf3'
  s.fillRect(0, 0, w, h)
  // perforations: bites out of the edge
  s.globalCompositeOperation = 'destination-out'
  for (let i = r; i < w; i += 3 * r) for (const yy of [0, h]) (s.beginPath(), s.arc(i, yy, r, 0, Math.PI * 2), s.fill())
  for (let i = r; i < h; i += 3 * r) for (const xx of [0, w]) (s.beginPath(), s.arc(xx, i, r, 0, Math.PI * 2), s.fill())
  s.globalCompositeOperation = 'source-over'
  const t = TIER[tier]
  s.fillStyle = tier === 'gold' ? '#d9b260' : t.bg
  s.fillRect(12, 12, w - 24, h - 24)
  s.strokeStyle = t.ink
  s.globalAlpha = 0.5
  s.lineWidth = 1.5
  s.strokeRect(17, 17, w - 34, h - 34)
  s.globalAlpha = 1
  s.fillStyle = t.ink
  s.textAlign = 'center'
  s.textBaseline = 'middle'
  s.font = `700 26px ${SERIF}`
  s.fillText(name.slice(0, 2), w / 2, h / 2 - 22)
  s.fillText(name.slice(2), w / 2, h / 2 + 10)
  s.font = `15px ${SERIF}`
  s.fillText(sub, w / 2, h - 34)

  ctx.save()
  ctx.translate(x + w / 2, y + h / 2)
  ctx.rotate(0.06)
  ctx.shadowColor = 'rgba(40,35,27,0.22)'
  ctx.shadowBlur = 10
  ctx.shadowOffsetY = 3
  ctx.drawImage(c, -w / 2, -h / 2)
  ctx.restore()
}

function qr(ctx: CanvasRenderingContext2D, url: string, x: number, y: number, size: number) {
  const q = qrcode(0, 'M')
  q.addData(url)
  q.make()
  const n = q.getModuleCount()
  const cell = size / (n + 4) // a quiet zone of 2 modules each side
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(x, y, size, size)
  ctx.fillStyle = C.ink
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (q.isDark(r, c)) ctx.fillRect(x + (c + 2) * cell, y + (r + 2) * cell, Math.ceil(cell), Math.ceil(cell))
}

/** Lay the letter out (paint=false only measures) and return its height. */
async function layout(ctx: CanvasRenderingContext2D, card: SavedCard, photo: HTMLImageElement | null, kanshan: HTMLImageElement | null, paint: boolean, step: string) {
  const story = card.story
  const r = rarity(story.votes)
  const x0 = PAD + IN
  let y = PAD + 38

  // the letter's paper is painted first (its height is known from the measuring pass)
  // meta line
  if (paint) {
    ctx.fillStyle = C.muted
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    ctx.font = `20px ${SERIF}`
    ctx.fillText(`No.${pad3(card.no)}   ·   采集于 ${dateOf(card.createdAt)}`, x0, y)
  }
  y += 24

  // the user's photo, cover-cropped, with the stamp over its top-right corner
  const ph = photo ? Math.min(Math.round((CW * photo.height) / photo.width), 620) : 420
  if (paint) {
    ctx.save()
    roundRect(ctx, x0, y, CW, ph, 6)
    ctx.clip()
    if (photo) {
      const s = Math.max(CW / photo.width, ph / photo.height)
      const w = photo.width * s
      const h = photo.height * s
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(photo, x0 + (CW - w) / 2, y + (ph - h) / 2, w, h)
    } else {
      ctx.fillStyle = '#ece6d8'
      ctx.fillRect(x0, y, CW, ph)
    }
    ctx.restore()
    stamp(ctx, x0 + CW - 112, y - 26, r.key, r.tier, r.key === 'gold' ? '首日封' : `· ${story.votes} 赞 ·`)
  }
  y += ph + 30

  // the thing's name
  const long = card.label.length > 10
  ctx.font = `700 ${long ? 38 : 50}px ${SERIF}`
  const labelLines = clamp(ctx, wrap(ctx, card.label, CW), 2, CW).lines
  const lh = long ? 52 : 64
  for (const l of labelLines) {
    y += lh
    if (paint) {
      ctx.fillStyle = C.ink
      ctx.textAlign = 'left'
      ctx.fillText(l, x0, y - 14)
    }
  }
  y += 6
  if (paint) {
    ctx.fillStyle = C.line
    ctx.fillRect(x0, y, CW, 1.5)
  }
  y += 10

  // found one step back from the photo: said, as on the card
  if (step) {
    ctx.font = `22px ${SANS}`
    for (const l of wrap(ctx, step, CW)) {
      y += 34
      if (paint) {
        ctx.fillStyle = C.muted
        ctx.fillText(l, x0, y - 8)
      }
    }
  }
  y += 18

  // the stranger's words, verbatim and whole: the picture grows to fit them (复核 R17). Only a stored excerpt far beyond
  // what the server ever gives (it caps them at 160 characters) is cut, to a continuous prefix with nothing added to
  // the quote; the note outside it says there is more.
  ctx.font = `30px ${SERIF}`
  const all = wrap(ctx, story.excerpt, CW - 46)
  const ex = { lines: all.slice(0, MAX_EXCERPT_LINES), cut: all.length > MAX_EXCERPT_LINES }
  if (paint) {
    ctx.fillStyle = C.tint
    ctx.globalAlpha = 0.8
    ctx.font = `76px Georgia, ${SERIF}`
    ctx.fillText('“', x0 - 6, y + 58)
    ctx.globalAlpha = 1
    ctx.font = `30px ${SERIF}`
  }
  for (const l of ex.lines) {
    y += 54
    if (paint) {
      ctx.fillStyle = C.ink
      ctx.fillText(l, x0 + 46, y - 12)
    }
  }
  if (ex.cut || story.excerptTruncated) {
    y += 34
    if (paint) {
      ctx.fillStyle = C.muted
      ctx.font = `19px ${SANS}`
      ctx.fillText('节选，原文还有后续', x0 + 46, y - 6)
    }
  }
  y += 26

  // byline: no remote avatar (it would taint the canvas); the author's first character instead
  const author = story.author || '一位知乎用户'
  const yr = story.editTime > 0 ? new Date(story.editTime * 1000).getFullYear() : 0
  if (paint) {
    ctx.fillStyle = '#e7e1d4'
    ctx.beginPath()
    ctx.arc(x0 + 22, y + 22, 22, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = C.muted
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `20px ${SANS}`
    ctx.fillText(story.author ? Array.from(story.author)[0] : '知', x0 + 22, y + 23)
    ctx.textAlign = 'left'
    ctx.fillStyle = C.ink
    ctx.font = `24px ${SANS}`
    ctx.fillText(author, x0 + 58, y + 23)
    const aw = ctx.measureText(author).width
    if (yr) {
      ctx.fillStyle = C.muted
      ctx.font = `20px ${SERIF}`
      ctx.fillText(`· ${yr}`, x0 + 58 + aw + 10, y + 23)
    }
    ctx.textAlign = 'right'
    ctx.fillStyle = C.muted
    ctx.font = `20px ${SANS}`
    ctx.fillText(`${story.votes} 赞`, x0 + CW, y + 23)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
  }
  y += 62

  // rarity line, tinted like the card
  if (paint) {
    const t = TIER[r.key]
    ctx.fillStyle = t.bg
    roundRect(ctx, x0, y, CW, 58, 10)
    ctx.fill()
    ctx.fillStyle = t.ink
    ctx.font = `700 22px ${SERIF}`
    ctx.fillText(r.line, x0 + 22, y + 37)
  }
  y += 58 + 22

  // where it is from
  ctx.font = `20px ${SANS}`
  const src = clamp(ctx, wrap(ctx, `出自知乎 ·《${story.title}》`, CW), 2, CW).lines
  for (const l of src) {
    y += 30
    if (paint) {
      ctx.fillStyle = C.muted
      ctx.fillText(l, x0, y - 6)
    }
  }
  const letterBottom = y + IN

  // below the letter: the app, 刘看山 and the way back to the original
  let fy = letterBottom + 34
  const qs = 150
  if (paint) {
    if (kanshan) ctx.drawImage(kanshan, PAD, fy - 4, 104, 104)
    const tx = PAD + (kanshan ? 116 : 0)
    ctx.fillStyle = C.ink
    ctx.font = `700 34px ${SERIF}`
    ctx.fillText('万物图鉴', tx, fy + 36)
    ctx.fillStyle = C.muted
    ctx.font = `20px ${SERIF}`
    ctx.fillText('每样东西，都有人记得', tx, fy + 70)
    ctx.font = `18px ${SANS}`
    ctx.fillText('拍下它，刘看山去知乎替你找到', tx, fy + 102)
    ctx.fillText('一位陌生人的真实经历', tx, fy + 128)
    qr(ctx, story.url, W - PAD - qs, fy - 8, qs)
    ctx.textAlign = 'center'
    ctx.fillStyle = C.muted
    ctx.font = `17px ${SANS}`
    ctx.fillText('扫码去知乎读原文', W - PAD - qs / 2, fy + qs + 18)
    ctx.textAlign = 'left'
  }
  fy += qs + 44
  return { letterBottom, height: fy }
}

/**
 * Draw `card` as a share picture; resolves to a JPEG blob. `signal`: the sheet was closed, stop. The user's own photo
 * is not optional: if it cannot be read this rejects with Error('photo') rather than export a letter without it.
 */
export async function renderShareImage(card: SavedCard, signal?: AbortSignal): Promise<Blob> {
  const [photo, kanshan] = await Promise.all([
    loadImage(card.photo, 10_000, signal), // a local data URL: fast, or broken
    loadImage(`${import.meta.env.BASE_URL}kanshan/hello.webp`, DECOR_MS, signal),
  ])
  signal?.throwIfAborted()
  if (!photo) throw new Error('photo')
  const step = matchLine(card.label, card.match)
  const measure = document.createElement('canvas').getContext('2d')!
  const { letterBottom, height } = await layout(measure, card, photo, kanshan, false, step)

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = Math.ceil(height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = C.page
  ctx.fillRect(0, 0, W, canvas.height)
  // the letter
  const gold = rarity(card.story.votes).key === 'gold'
  ctx.save()
  ctx.shadowColor = 'rgba(40,35,27,0.12)'
  ctx.shadowBlur = 24
  ctx.shadowOffsetY = 6
  ctx.fillStyle = C.paper
  roundRect(ctx, PAD, PAD, W - 2 * PAD, letterBottom - PAD, 14)
  ctx.fill()
  ctx.restore()
  ctx.lineWidth = gold ? 4 : 1.5
  ctx.strokeStyle = gold ? '#d8b66c' : C.line
  roundRect(ctx, PAD, PAD, W - 2 * PAD, letterBottom - PAD, 14)
  ctx.stroke()
  {
    // the 已收录 postmark, as on the card
    ctx.save()
    ctx.translate(W - PAD - 96, letterBottom - 40)
    ctx.rotate(-0.28)
    ctx.strokeStyle = C.seal
    ctx.globalAlpha = 0.7
    ctx.lineWidth = 2.5
    ctx.beginPath()
    ctx.ellipse(0, 0, 62, 40, 0, 0, Math.PI * 2)
    ctx.stroke()
    ctx.fillStyle = C.seal
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `800 22px ${SERIF}`
    ctx.fillText('已收录', 0, 1)
    ctx.restore()
  }
  await layout(ctx, card, photo, kanshan, true, step)
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.92))
}
