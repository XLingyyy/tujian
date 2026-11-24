import type { ApiResponse, Candidate, CandidateResult, ChatTurn, Health, IdentifyResult, MatchMode, Media, MemoryItem, PickResult, ReplyResult, StoryMatch } from '../../shared/types.ts'

/** The search protocol this page speaks: exact names first, then at most one step back (2026-11-24). */
export const MATCH_MODE: MatchMode = 'tiered-v1'

export class ApiError extends Error {
  constructor(
    message: string,
    public code?: string,
    public status?: number,
    public retryAfter?: number, // seconds, when the server knows (rate limit window, daily budget)
  ) {
    super(message)
  }
  /** Trying again right away cannot help: lookups are switched off or out of budget (the 图鉴 still works). */
  get final() {
    return this.code === 'budget_exhausted' || this.code === 'service_unavailable'
  }
}

// Empty = same origin (dev via Vite proxy, or the page served by the API server itself).
// The AiWorks build sets VITE_API_BASE to the CloudBase API (scripts/pack-aiworks.mjs).
const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The CloudBase gateway answers 502/503/504 with an HTML page when the instance is not up (cold start). */
const GATEWAY = new Set([502, 503, 504])

async function post<T>(path: string, body: unknown, timeoutMs = 45_000, onHeaders?: (h: Headers) => void): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(API_BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    const json = (await res.json().catch(() => null)) as ApiResponse<T> | null
    if (!json || typeof json !== 'object') {
      if (GATEWAY.has(res.status)) {
        lastHealth = null // the server is not there: the next scan wakes it up first
        throw new ApiError('看山那边还没准备好，照片还在，等一下再试一次', 'gateway', res.status)
      }
      throw new ApiError('网络不太好，再试一次', undefined, res.status)
    }
    if (!json.ok) throw new ApiError(json.error || '出了点问题，再试一次', json.code, res.status, json.retryAfterSeconds)
    onHeaders?.(res.headers)
    return json
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw new ApiError(ctrl.signal.aborted ? '等太久了，再试一次' : '网络不太好，再试一次', ctrl.signal.aborted ? 'timeout' : 'network')
  } finally {
    clearTimeout(timer)
  }
}

const isHealth = (x: unknown): x is Health =>
  !!x && typeof x === 'object' && ((x as Health).llm === 'live' || (x as Health).llm === 'mock') && ((x as Health).zhihu === 'live' || (x as Health).zhihu === 'mock')

/** One GET /api/health. A rate-limit or other error JSON is not a Health (review 2026-11-24 B04). */
async function probe(timeoutMs: number): Promise<Health | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(API_BASE + '/api/health', { signal: ctrl.signal, cache: 'no-store' })
    if (!res.ok) return null
    const json: unknown = await res.json().catch(() => null)
    return isHealth(json) ? { ...json, mockObjects: Array.isArray(json.mockObjects) ? json.mockObjects : [] } : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** A good answer this recent means the instance is up: a scan starts right away. */
const FRESH_MS = 2 * 60_000
/** Waking a cold instance took ~30 s once (2026-11-24); give up a little after that. */
const WAKE_BUDGET_MS = 45_000
let lastHealth: { at: number; health: Health } | null = null
let waking: Promise<Health | null> | null = null

/**
 * Make sure the API is up: probe /api/health, retrying with backoff (1, 2, 4, 8 s + jitter) for up to ~45 s.
 * Callers share one attempt in flight. Resolves null when the server stayed unreachable.
 */
export function ready(): Promise<Health | null> {
  if (lastHealth && Date.now() - lastHealth.at < FRESH_MS) return Promise.resolve(lastHealth.health)
  if (waking) return waking
  waking = (async () => {
    const start = Date.now()
    let wait = 1000
    for (;;) {
      const h = await probe(10_000)
      if (h) {
        lastHealth = { at: Date.now(), health: h }
        return h
      }
      if (Date.now() - start + wait > WAKE_BUDGET_MS) return null
      await sleep(wait + Math.random() * 300)
      wait = Math.min(wait * 2, 8000)
    }
  })().finally(() => {
    waking = null
  })
  return waking
}

export const api = {
  /** images[0] is the main shot; the rest are more of the same scene. `note`: the user's optional line. */
  identify: (images: string[], hint?: string, note = '') =>
    post<IdentifyResult>('/api/identify', { image: images[0], images: images.slice(1), hint, note, matchMode: MATCH_MODE }),
  /** `partial`: one of the searches failed (X-Search-Partial), so "no story" may only mean "not searched yet". */
  candidates: async (names: string[], exclude: string[]) => {
    let partial = false
    const r = await post<CandidateResult>('/api/candidates', { names, exclude, matchMode: MATCH_MODE }, undefined, (h) => {
      partial = h.get('X-Search-Partial') === '1'
    })
    return { ...r, partial: partial || !!r.searchMeta?.partial }
  },
  /** `match`: which layer this batch is judged against (tiered search); omitted for a server without a search plan. */
  pick: (label: string, names: string[], candidates: Candidate[], scene = '', media: Media = '', note = '', match?: StoryMatch) =>
    post<PickResult>('/api/pick', { label, names, candidates, scene, media, note, ...(match && { match }) }),
  reply: (label: string, excerpt: string, turns: ChatTurn[], memory: MemoryItem[], note = '') =>
    post<ReplyResult>('/api/reply', { label, excerpt, turns: turns.map(({ by, text }) => ({ by, text })), memory, note }),
}
