import { get, update } from 'idb-keyval'
import type { ChatTurn, Media, MemoryItem, Mood, Story, StoryMatch } from '../../shared/types.ts'

// Everything personal lives on the user's device (IndexedDB). The server keeps no user data,
// which is also why the app needs no database.

export interface SavedCard {
  id: string
  no: number
  createdAt: number
  label: string
  photo: string // small JPEG data URL (the main shot)
  photos?: string[] // extra shots of the same scene, small JPEG data URLs
  scanId?: string // cards found for the same scan ("再找一个人") share it
  story: Story
  note: string
  question: string
  remark?: string // 刘看山's first line when he saw the photo
  userNote?: string // the user's own line at upload
  talk?: ChatTurn[] // the after-card chat, starting with `question`
  answer?: string // cards saved before 2026-11-18 (one answer, one reply); new cards use `talk`
  reply?: string
  memoryNote?: string
  match?: StoryMatch // the layer the story was found in; category / prototype = one step back from the photo (2026-11-24)
  mood?: Mood // the story's mood as 刘看山 read it; picks his pose
  take?: string // a song nobody wrote about: 刘看山's own line on it (the card holds a similar song's story)
  media?: Media // the photographed work (game / song / video); kept from 2026-11-25 so the chat knows what the photo was
}

const KEY = 'cards.v1'

/**
 * The stored 图鉴, or null when IndexedDB could not be read just now (blocked, private mode, a transient error).
 * null is not "empty": the page says it could not read the 图鉴 and offers to read again (复核 R06).
 */
export async function loadCards(): Promise<SavedCard[] | null> {
  try {
    const v = await get(KEY)
    return Array.isArray(v) ? (v as SavedCard[]) : []
  } catch {
    return null
  }
}

/** What the chat should know about the photo: a similar-song card saved before `media` was kept is a song card. */
export const mediaOf = (c: SavedCard): Media => c.media || (c.match?.kind === 'similar' ? 'song' : '')

/**
 * Lines 刘看山 said before 2026-11-25 claimed 还没人讲过《X》 after one limited search. Shown, they now say what is
 * true (复核 R15). Display only, and only that exact sentence we generated; nobody's own words are rewritten.
 */
export function shownLine(text: string, label: string) {
  const old = `还没人讲过《${label}》。`
  return text.startsWith(old) ? `这次没找到讲《${label}》的故事。` + text.slice(old.length) : text
}

/**
 * Change the stored 图鉴 in one IndexedDB read-write transaction and return what was stored, or null when
 * storage is unavailable (private mode / blocked: the caller keeps the session in memory). Reading the latest
 * copy inside the transaction keeps two open tabs from overwriting each other's cards (review 2026-11-19).
 */
export async function commitCards(change: (stored: SavedCard[]) => SavedCard[]): Promise<SavedCard[] | null> {
  let next: SavedCard[] | null = null
  try {
    await update<SavedCard[]>(KEY, (stored) => (next = change(stored ?? [])))
    return next
  } catch {
    return null
  }
}

/** Next card number, taken from the cards as stored at commit time (two scans finishing together get 1 and 2). */
export const nextNo = (cards: SavedCard[]) => cards.reduce((m, c) => Math.max(m, c.no), 0) + 1

export const memoryFrom = (cards: SavedCard[]): MemoryItem[] =>
  cards.filter((c) => c.memoryNote).map((c) => ({ label: c.label, note: c.memoryNote! }))

export const seenFrom = (cards: SavedCard[]): string[] => cards.map((c) => c.story.url.split('?')[0])

/** Distinct things photographed (a scan can yield several cards via "再找一个人"). */
export const thingsCount = (cards: SavedCard[]) => new Set(cards.map((c) => c.scanId ?? c.id)).size

/**
 * The card says so when its story was found one step back from the photo (card, album, share picture):
 * e.g. 照片拍的是澳门巴黎人铁塔，这段故事发生在它的原型埃菲尔铁塔. Empty for an exact match or an old card.
 * It states the relation only: a limited search, or a story about X already in the 图鉴, cannot prove that nobody
 * wrote about X (复核 R15). Computed when shown, so old cards read the same way.
 */
export function matchLine(label: string, match?: StoryMatch) {
  if (!match || match.kind === 'exact' || !match.topic) return ''
  if (match.kind === 'prototype') return `照片拍的是${label}，这段故事发生在它的原型${match.topic}`
  if ((match.kind as string) === 'similar') return `截图里是《${label}》，这段讲的是一首相似的歌：${match.topic}`
  return `照片拍的是${label}，这段讲的是${match.topic}`
}

export type Tier = 'gold' | 'blue' | 'green' | 'plain'

/** Fewer upvotes = the rarer find. On 229 real cards (2026-11-18): 鲜为人知 54%, 未被发现 22%, 小有回响 18%,
 *  广为流传 7%. 未被发现 is the gold one. Votes are a snapshot from search time (cached up to 6 h), so the copy only
 *  says nobody had upvoted it before the user, never that the user is the first to see it (review 2026-11-24 A13). */
export function rarity(votes: number): { tier: string; key: Tier; line: string } {
  if (votes <= 0) return { tier: '未被发现', key: 'gold', line: '在你之前，还没有人为它点过赞' }
  if (votes < 10) return { tier: '鲜为人知', key: 'plain', line: `在你之前，只有 ${votes} 个人点过赞` }
  if (votes < 100) return { tier: '小有回响', key: 'green', line: `${votes} 个人为它点过赞` }
  return { tier: '广为流传', key: 'blue', line: `已有 ${votes} 人点过赞` }
}
