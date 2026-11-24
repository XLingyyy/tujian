import type { Candidate } from '../shared/types.ts'
import { ApiError } from './errors.ts'
const MIN_TEXT = 60
// A card links back to the source thread, so never surface self-harm threads, however warm the excerpt.
const UNSAFE = /自杀|轻生|想死|不想活|活着的理由|活下去的理由|结束生命|结束自己|寻死|割腕|跳楼|安眠药/
// Questions that solicit invented stories. On the 470 labelled research candidates this title filter
// removed 3 (all fiction) and 0 usable stories; the model alone kept picking the 拖鞋 horror one.
const FICTION_TITLE = /寒意|细思极恐|恐怖|灵异|诡异|毛骨悚然|鬼故事|闹鬼|撞鬼|脑洞|短篇|小说|悬疑|惊悚|瘆人|吓人/

/** Deterministic pre-filter applied before the model sees anything (also used by scripts/eval-pick.ts). */
export const keepCandidate = (c: Candidate) =>
  c.text.length >= MIN_TEXT && !UNSAFE.test(c.title) && !UNSAFE.test(c.text) && !FICTION_TITLE.test(c.title)

function originalLink(value: string, id: string) {
  if (value.length > 2048 || /[\s\\]/u.test(value)) return false
  let u: URL
  try { u = new URL(value) } catch { return false }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return false
  const answer = u.hostname === 'www.zhihu.com' && /^\/question\/\d+\/answer\/(\d+)$/.exec(u.pathname)
  const article = u.hostname === 'zhuanlan.zhihu.com' && /^\/p\/\d+$/.test(u.pathname)
  const directAnswer = u.hostname === 'www.zhihu.com' && /^\/answer\/\d+$/.test(u.pathname)
  if (!answer && !article && !directAnswer) return false
  if (![...u.searchParams].some(([k, v]) => k.startsWith('utm_') && v.trim())) return false
  return id === u.origin + u.pathname || (answer && id === 'https://www.zhihu.com/answer/' + answer[1])
}

export function hasCandidateFields(value: unknown): value is Candidate {
  if (!value || typeof value !== 'object') return false
  const c = value as Record<string, unknown>
  const strings = ['id', 'url', 'title', 'text', 'author', 'avatar', 'contentType']
  if (!strings.every(k => typeof c[k] === 'string')) return false
  const { url, id, author, avatar, contentType } = value as Candidate
  return !!originalLink(url, id) && author.length <= 200 && avatar.length <= 2048 && contentType.length <= 60
    && [c.votes, c.comments, c.editTime].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
}

// Copy long slices so a cached prefix cannot retain the much larger upstream string.
function boundedText(text: string, length: number) {
  if (text.length <= length) return text
  if (/[\uD800-\uDBFF]/.test(text[length - 1])) length--
  return Buffer.from(text.slice(0, length), 'utf16le').toString('utf16le')
}

/** Screen the full cleaned source before clipping. Only documented fields leave this boundary. */
export function prepareCandidate(c: Candidate): Candidate | null {
  if (!keepCandidate(c)) return null
  return {
    id: c.id, url: c.url, title: boundedText(c.title, 200), text: boundedText(c.text, 3000),
    author: c.author, avatar: c.avatar, votes: c.votes, comments: c.comments,
    contentType: c.contentType, editTime: c.editTime,
  }
}

/** Validate the old wire format, then pass only the documented fields to the picker. */
export function readCandidates(value: unknown): Candidate[] {
  if (!Array.isArray(value) || value.length > 20) throw new ApiError('invalid_request')
  const candidates: Candidate[] = []
  for (const c of value) {
    if (!hasCandidateFields(c)) throw new ApiError('invalid_request')
    const candidate = prepareCandidate(c)
    if (candidate) candidates.push(candidate)
  }
  return candidates
}
