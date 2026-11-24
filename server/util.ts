/** Small TTL + size-bounded cache (in-memory; lost on restart, which is fine). */
export class TtlCache<V> {
  private map = new Map<string, { v: V; exp: number }>()
  constructor(
    private ttlMs: number,
    private max: number,
  ) {}
  get(k: string): V | undefined {
    const e = this.map.get(k)
    if (!e) return undefined
    if (Date.now() > e.exp) {
      this.map.delete(k)
      return undefined
    }
    this.map.delete(k) // refresh LRU order
    this.map.set(k, e)
    return e.v
  }
  set(k: string, v: V) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value as string)
    this.map.set(k, { v, exp: Date.now() + this.ttlMs })
  }
}

/** Limits how many async jobs run at once (Zhihu rate-limits at 3 concurrent). */
export class Semaphore {
  private queue: (() => void)[] = []
  private active = 0
  constructor(private limit: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.queue.push(r))
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function fetchJson<T>(url: string, init: RequestInit, ms: number): Promise<{ res: Response; body: T | null }> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal })
    try {
      return { res, body: await res.json() as T }
    } catch (e) {
      if (e instanceof SyntaxError) return { res, body: null }
      throw e
    }
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error(`timeout after ${ms}ms`)
    throw e
  } finally {
    clearTimeout(t)
  }
}

/** Strip Zhihu highlight tags / html entities and normalize whitespace for comparisons. */
export function cleanText(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/‍/g, '')
}

/** Pull the first JSON object out of a model reply (tolerates ```json fences / chatter). */
export function parseJsonObject<T>(raw: string): T {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('no JSON object in model reply')
  return JSON.parse(body.slice(start, end + 1)) as T
}

/** "https://*.aiworks.site,http://localhost:*" -> predicate. "*." = one or more subdomains, ":*" = any (or no) port. */
export function originMatcher(list: string): (origin: string) => boolean {
  const patterns = list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => {
      const src = p
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&') // escape everything except "*"
        .replace('*\\.', '([a-z0-9-]+\\.)+')
        .replace(':*', '(:\\d+)?')
      return new RegExp(`^${src}$`, 'i')
    })
  return (origin) => patterns.some((r) => r.test(origin))
}
