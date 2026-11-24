// Whitespace, punctuation and symbols: ignored when locating the model's excerpt in the original.
const LOOSE = /[\s\p{P}\p{S}]/u
const CLOSERS = /[。！？!?…”’」』）)]/

function finishShortExcerpt(original: string, from: number, to: number): string {
  const fragment = original.slice(from, to)
  if (fragment.length >= 40 || /[。！？!?…][”’」』）)]*$/.test(fragment)) return fragment.trim()
  const tail = original.slice(to, from + 120)
  const end = tail.search(/[。！？!?…]/)
  if (end >= 0) {
    to += end + 1
    while (to < original.length && CLOSERS.test(original[to])) to++
  } else {
    const comma = tail.lastIndexOf('，')
    if (comma >= 0) to += comma + 1
  }
  return original.slice(from, to).trim()
}

/**
 * The product promise: 刘看山 only picks, never writes. The excerpt shown on a card must be
 * a continuous piece of the original text. The model's copy is only used to *locate* the piece:
 * whitespace / punctuation differences are tolerated (casual answers often end a sentence with a bare
 * line break and the model adds "。": 6 of 18 game picks on 2026-11-18), and the slice returned is
 * always the original's own text. Anything else (reordered, retyped) falls back to a deterministic cut.
 */
export function verifyExcerpt(excerpt: string, original: string): string | null {
  const e = excerpt.trim().replace(/^["“「]|["”」]$/g, '')
  if (e.length < 12) return null
  const exact = original.indexOf(e)
  if (exact >= 0) return finishShortExcerpt(original, exact, exact + e.length)
  // iterate by code point (emoji are symbols too); idx maps each code unit of `flat` back to `original`
  let target = ''
  for (const ch of e) if (!LOOSE.test(ch)) target += ch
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

const SENTENCE_END = /[。！？!?\n]/

/** Keep cards short: prefer a sentence end. The text is always a continuous original slice; when it has
 *  to stop mid-sentence, the "…" (ours, not the model's) tells the reader it goes on (2/27 eval-pick
 *  excerpts on 2026-11-18 had no sentence end within 160 chars). */
export function trimExcerpt(excerpt: string, max = 160, min = 40): string {
  const e = excerpt.trim()
  if (e.length <= max) return e
  for (let i = max - 1; i >= min; i--) if (SENTENCE_END.test(e[i])) return e.slice(0, i + 1).trim()
  const comma = e.lastIndexOf('，', max - 1)
  return `${e.slice(0, comma >= min ? comma : max).trim()}…`
}

/** Deterministic excerpt: the sentence(s) around the first mention of any name, <= max chars. */
export function fallbackExcerpt(original: string, names: string[], max = 120): string {
  const text = original.trim()
  let hit = -1
  for (const n of names) {
    const i = text.indexOf(n)
    if (i >= 0 && (hit < 0 || i < hit)) hit = i
  }
  if (hit < 0) hit = 0
  let start = hit
  while (start > 0 && !SENTENCE_END.test(text[start - 1])) start--
  let end = hit
  while (end < text.length && end - start < max) {
    if (SENTENCE_END.test(text[end]) && end - start >= 30) {
      end++
      break
    }
    end++
  }
  return text.slice(start, Math.min(end, start + max)).trim()
}
