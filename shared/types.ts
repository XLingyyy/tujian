// Types shared by server and web. Keep this file dependency-free.

/** One Zhihu search result, normalized. */
export interface Candidate {
  id: string // canonical url
  url: string // url with Zhihu's utm params (keep them)
  title: string
  text: string // ContentText with <em> stripped
  author: string // '' when the API returned no name
  avatar: string
  votes: number
  comments: number
  contentType: string
  editTime: number // unix seconds
}

export type IdentifyKind = 'object' | 'person' | 'sensitive' | 'unclear'

/** A screenshot (or photo of a screen) of a game / song / film: the subject is the work, not what is drawn in it. */
export type Media = 'game' | 'song' | 'video' | ''

export type MatchMode = 'tiered-v1'
export interface StoryMatch {
  kind: 'exact' | 'category' | 'prototype' | 'similar'
  topic: string
}
export interface SearchPlan {
  exactNames: string[]
  expansion?: { kind: 'category' | 'similar'; name: string }
    | { kind: 'prototype'; name: string; protoPlace?: string } // 原型所在城市或地区，供核对提问，不展示
}
export interface SearchMeta {
  attemptedNames: string[]
  partial: boolean
  hasUndelivered: boolean
  /**
   * tiered-v1 (复核 R01, 2026-11-25): the names to send back next — with every candidate judged so far in `exclude` —
   * to see the rest of this layer: names whose query failed, names with more results than this batch delivered, and
   * names not reached (after the server's own expansion, e.g. a song's bare 《歌名》). Sending them back verbatim must
   * search the same thing. [] = this layer has been searched through. Absent from servers before 2026-11-25.
   */
  continueNames?: string[]
}
export interface CandidateResult {
  candidates: Candidate[]
  usedName: string
  queries: string[]
  searchMeta?: SearchMeta
}

export interface IdentifyResult {
  searchPlan?: SearchPlan
  take?: string // 刘看山对截图中原歌的一句感受
  kind: IdentifyKind
  media: Media
  label: string // display name, e.g. 保温杯 (for a recognized work: its title, e.g. 我的世界)
  queryNames: string[] // mid-level first, then broader / alternative (a recognized landmark goes first)
  remark: string // 刘看山's first line about the photo
  scene: string // objective one-liner of what the photo shows; sent back to /api/pick to reject same-name-different-thing stories. Not displayed.
  memo: string // what the user's own line at upload says about their thing, third person ("缝纫机是外婆留下的"); '' if none
}

/** What the user has told 刘看山 before; sent with requests (server is stateless). */
export interface MemoryItem {
  label: string
  note: string // e.g. 保温杯是妈妈在火车站超市买的
}

export interface Story {
  url: string
  title: string
  author: string
  avatar: string
  votes: number
  comments: number
  contentType: string
  editTime: number
  excerpt: string // verbatim continuous substring of the original text
  excerptTruncated?: boolean // 引文停在半句，提示放在引文外
  excerptSource: 'model' | 'fallback'
}

export const MOODS = ['好笑', '得意', '热闹', '平常', '暖', '心动', '紧张', '想念', '遗憾', '难过', '心疼'] as const
export type Mood = typeof MOODS[number]

export interface PickResult {
  mood?: Mood
  match?: StoryMatch
  story: Story | null
  note: string // 刘看山's short reflection
  question: string // one optional question about the user's own object
  checked: number // how many candidates were judged
}

/** One line of the after-card chat. The first one is 刘看山's question from /api/pick. */
export interface ChatTurn {
  by: 'kanshan' | 'user'
  text: string
  ask?: boolean // 刘看山 asked something (the chat is open while the last turn is an ask)
}

/** POST /api/reply body. `media` / `match` are new (复核 R02, 2026-11-25); older pages send neither. */
export interface ReplyRequest {
  label: string // what the user photographed (the card's label)
  excerpt: string // the stranger's story, which may be about `match.topic` rather than `label`
  turns: ChatTurn[]
  memory: MemoryItem[]
  note?: string
  media?: Media // the photographed work's media; a 'similar' match without it is a song card saved before media was kept
  match?: StoryMatch // which layer the story came from; absent = exact (old cards, old pages)
}

export interface ReplyResult {
  reply: string
  ask: string // follow-up question; '' = 刘看山 wraps the chat up
  memoryNote: string // everything the user has said about this thing so far, third person
}

export interface Health {
  zhihu: 'live' | 'mock'
  llm: 'live' | 'mock'
  mockObjects: string[] // available fixture objects in mock mode
  models: { vision: string; text: string } // model ids in use (not secret; lets us check the console settings)
  oauth?: { authorizeUrl: string } // present only when 知乎登录 is configured (2026-12-05)
}

/** The signed-in Zhihu user's public profile; kept on the device only. The OAuth token never leaves the server. */
export interface ZhihuUser {
  id: string // hash_id
  name: string
  avatar: string // https URL or ''
  headline: string
}

export type ApiErrorCode = 'server_busy' | 'budget_exhausted' | 'service_unavailable' | 'upstream_timeout'
  | 'upstream_invalid' | 'invalid_request' | 'rate_limited' | 'zhihu_busy' | 'internal'
  | 'login_failed' // Zhihu refused the authorization code or the profile read (2026-12-05)
  | 'upstream_rate_limited' // a model / Zhihu HTTP 429 not covered by a business code (复核 R08); comes with retryAfterSeconds

export type ApiResponse<T> = ({ ok: true } & T) | { ok: false; error: string; code?: string; retryAfterSeconds?: number }
