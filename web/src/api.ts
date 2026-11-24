import type { ApiResponse, Candidate, ChatTurn, Health, IdentifyResult, Media, MemoryItem, PickResult, ReplyResult } from '../../shared/types.ts'

export class ApiError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

// Empty = same origin (dev via Vite proxy, or the page served by the API server itself).
// The AiWorks build sets VITE_API_BASE to the CloudBase API (scripts/pack-aiworks.mjs).
const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '')

async function post<T>(path: string, body: unknown, timeoutMs = 45_000): Promise<T> {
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
    if (!json) throw new ApiError('网络不太好，再试一次')
    if (!json.ok) throw new ApiError(json.error, json.code)
    return json
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw new ApiError(ctrl.signal.aborted ? '等太久了，再试一次' : '网络不太好，再试一次')
  } finally {
    clearTimeout(timer)
  }
}

export const api = {
  health: async (): Promise<Health | null> => {
    try {
      return (await (await fetch(API_BASE + '/api/health')).json()) as Health
    } catch {
      return null
    }
  },
  /** images[0] is the main shot; the rest are more of the same scene. `note`: the user's optional line. */
  identify: (images: string[], hint?: string, note = '') =>
    post<IdentifyResult>('/api/identify', { image: images[0], images: images.slice(1), hint, note }),
  candidates: (names: string[], exclude: string[]) =>
    post<{ candidates: Candidate[]; usedName: string; queries: string[] }>('/api/candidates', { names, exclude }),
  pick: (label: string, names: string[], candidates: Candidate[], scene = '', media: Media = '', note = '') =>
    post<PickResult>('/api/pick', { label, names, candidates, scene, media, note }),
  reply: (label: string, excerpt: string, turns: ChatTurn[], memory: MemoryItem[], note = '') =>
    post<ReplyResult>('/api/reply', { label, excerpt, turns: turns.map(({ by, text }) => ({ by, text })), memory, note }),
}
