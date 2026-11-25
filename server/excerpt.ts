// Whitespace, punctuation and symbols: ignored when locating the model's excerpt in the original.
const LOOSE = /[\s\p{P}\p{S}]/u
function looseText(text: string) {
  return Array.from(text).filter(ch => !LOOSE.test(ch)).join('')
}

/** Evidence may be shorter than an excerpt. Empty/punctuation-only evidence proves nothing. */
export function containsEvidence(displayed: string, evidence: unknown) {
  if (typeof evidence !== 'string') return false
  const target = looseText(evidence)
  return target.length > 0 && looseText(displayed).includes(target)
}

const CLOSERS = /[。！？!?…”’」』）)]/

const SENTENCE_END = /[。！？!?…\n]/
const endsSentence = /(?:[。！？!?….]|\n)[”’」』）)]*\s*$/u

interface Excerpt {
  text: string
  shortened: boolean
  truncated: boolean
}

function sliceExcerpt(original: string, from: number, to: number, shortened = false): Excerpt {
  // Keep surrogate pairs intact at a hard length limit.
  if (to < original.length && /[\uD800-\uDBFF]/.test(original[to - 1])) to--
  const slice = original.slice(from, to)
  const rest = original.slice(to)
  return { text: slice.trim(), shortened, truncated: !!rest.trim() && !endsSentence.test(slice) && !/^[^\S\n]*\n/.test(rest) }
}

function finishShortExcerpt(original: string, from: number, to: number) {
  const fragment = original.slice(from, to)
  if (fragment.length >= 40 || /[。！？!?…][”’」』）)]*$/.test(fragment)) return sliceExcerpt(original, from, to)
  const tail = original.slice(to, from + 120)
  const end = tail.search(/[。！？!?…]/)
  if (end >= 0) {
    to += end + 1
    while (to < original.length && CLOSERS.test(original[to])) to++
  } else {
    const comma = tail.lastIndexOf('，')
    if (comma >= 0) to += comma + 1
  }
  return sliceExcerpt(original, from, to)
}

/**
 * The product promise: 刘看山 only picks, never writes. The excerpt shown on a card must be
 * a continuous piece of the original text. The model's copy is only used to *locate* the piece:
 * whitespace / punctuation differences are tolerated (casual answers often end a sentence with a bare
 * line break and the model adds "。": 6 of 18 game picks on 2026-11-18), and the slice returned is
 * always the original's own text. Anything else (reordered, retyped) falls back to a deterministic cut.
 */
export function verifyExcerpt(excerpt: string, original: string): Excerpt | null {
  const e = excerpt.trim().replace(/^["“「]|["”」]$/g, '')
  if (e.length < 12) return null
  const exact = original.indexOf(e)
  if (exact >= 0) {
    let to = exact + e.length
    while (to < original.length && CLOSERS.test(original[to])) to++
    return finishShortExcerpt(original, exact, to)
  }
  // iterate by code point (emoji are symbols too); idx maps each code unit of `flat` back to `original`
  const target = looseText(e)
  if (target.length < 12) return null
  const idx: number[] = []
  let flat = ''
  for (let i = 0; i < original.length; ) {
    const ch = String.fromCodePoint(original.codePointAt(i)!)
    if (!LOOSE.test(ch)) {
      flat += ch
      for (let k = 0; k < ch.length; k++) idx.push(i + k)
    }
    i += ch.length
  }
  const at = flat.indexOf(target)
  if (at < 0) return null
  const from = idx[at]
  let to = idx[at + target.length - 1] + 1
  while (to < original.length && CLOSERS.test(original[to])) to++ // keep the sentence's own closing mark
  return finishShortExcerpt(original, from, to)
}

/** Clip an already located original slice. Only the card metadata carries the mid-sentence marker. */
export function trimExcerpt(excerpt: Excerpt, max = 160, min = 40): Excerpt {
  const e = excerpt.text
  if (e.length <= max) return excerpt
  for (let i = max - 1; i >= min - 1; i--) {
    if (SENTENCE_END.test(e[i])) {
      let end = i + 1
      while (end < max && CLOSERS.test(e[end])) end++
      return sliceExcerpt(e, 0, end, true)
    }
  }
  const comma = e.lastIndexOf('，', max - 1)
  return sliceExcerpt(e, 0, comma >= min ? comma : max, true)
}

/** Deterministic excerpt: the sentence(s) around the first mention of any name, <= max chars. */
export function fallbackExcerpt(original: string, names: string[], max = 120): Excerpt {
  const text = original.trim()
  let hit = -1
  let nameLength = 0
  for (const n of names) {
    if (!n || n.length > max) continue
    const i = text.indexOf(n)
    if (i >= 0 && (hit < 0 || i < hit || (i === hit && n.length > nameLength))) {
      hit = i
      nameLength = n.length
    }
  }
  if (hit < 0) hit = 0
  let start = hit
  while (start > 0 && !SENTENCE_END.test(text[start - 1])) start--
  if (hit + nameLength > start + max) {
    start = hit - Math.floor((max - nameLength) / 2)
    if (/[\uDC00-\uDFFF]/.test(text[start]) && start < hit) start++
  }
  let end = hit + nameLength
  while (end < text.length && end - start < max) {
    if (SENTENCE_END.test(text[end]) && end - start >= 30) {
      end++
      break
    }
    end++
  }
  const to = Math.min(end, start + max)
  return sliceExcerpt(text, start, to, to < text.length)
}
