import { ApiError } from './errors.ts'

/** TTL/LRU cache for JSON values. Store the bounded serialization so fields cannot retain the upstream response buffer. */
export class TtlCache<V> {
  private map = new Map<string, { json: string; exp: number; bytes: number }>()
  private bytes = 0
  constructor(
    private ttlMs: number,
    private max: number,
    private maxBytes: number,
  ) {}
  private remove(k: string) {
    const entry = this.map.get(k)
    if (entry) {
      this.bytes -= entry.bytes
      this.map.delete(k)
    }
  }
  get(k: string): V | undefined {
    const e = this.map.get(k)
    if (!e) return undefined
    if (Date.now() >= e.exp) {
      this.remove(k)
      return undefined
    }
    this.map.delete(k) // refresh LRU order
    this.map.set(k, e)
    return JSON.parse(e.json) as V
  }
  set(k: string, v: V) {
    const json = JSON.stringify(v)
    const bytes = Buffer.byteLength(k) + Buffer.byteLength(json)
    this.remove(k)
    if (bytes > this.maxBytes) return
    while (this.map.size >= this.max || this.bytes + bytes > this.maxBytes) {
      this.remove(this.map.keys().next().value!)
    }
    this.map.set(k, { json, exp: Date.now() + this.ttlMs, bytes })
    this.bytes += bytes
  }
}

export interface RequestTime {
  deadline: number
  signal?: AbortSignal
}

export function remaining(time: RequestTime) {
  time.signal?.throwIfAborted()
  const ms = time.deadline - Date.now()
  if (ms <= 0) throw new ApiError('upstream_timeout')
  return ms
}

/** Use an ordinary timer so disposal and the fake-clock tests cover body reads as well as fetch. */
export function timedSignal(time: RequestTime, maxMs = Infinity) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new ApiError('upstream_timeout')), Math.min(remaining(time), maxMs))
  const signal = time.signal ? AbortSignal.any([time.signal, ctrl.signal]) : ctrl.signal
  return { signal, dispose: () => clearTimeout(timer) }
}

export function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** The departing job transfers its occupied slot directly to the oldest live waiter. */
export class Semaphore {
  private readonly queue = new Set<() => boolean>()
  private active = 0
  constructor(private limit: number, private maxQueue: number, private waitMs: number) {}

  private release() {
    for (const take of this.queue) if (take()) return
    this.active--
  }

  private acquire(time: RequestTime) {
    const left = remaining(time)
    if (this.active < this.limit) {
      this.active++
      return
    }
    if (this.queue.size >= this.maxQueue) throw new ApiError('server_busy')
    const expires = Date.now() + Math.min(left, this.waitMs)
    return new Promise<void>((resolve, reject) => {
      const expired = () => Date.now() >= time.deadline ? new ApiError('upstream_timeout') : new ApiError('server_busy')
      const take = () => {
        cleanup()
        if (time.signal?.aborted || Date.now() >= expires) {
          reject(time.signal?.reason ?? expired())
          return false
        }
        resolve()
        return true
      }
      const cleanup = () => {
        this.queue.delete(take)
        clearTimeout(timer)
        time.signal?.removeEventListener('abort', abort)
      }
      const abort = () => { cleanup(); reject(time.signal?.reason ?? expired()) }
      const timer = setTimeout(abort, Math.min(left, this.waitMs))
      this.queue.add(take)
      time.signal?.addEventListener('abort', abort, { once: true })
    })
  }

  async run<T>(time: RequestTime, fn: () => Promise<T>): Promise<T> {
    await this.acquire(time)
    try {
      remaining(time)
      return await fn()
    } finally {
      this.release()
    }
  }
}

export async function fetchJson<T>(url: string, init: RequestInit, time: RequestTime, maxMs: number, reserve: () => void) {
  const attempt = { ...time, deadline: Math.min(time.deadline, Date.now() + maxMs) }
  const timer = timedSignal(attempt)
  try {
    reserve()
    const res = await fetch(url, { ...init, signal: timer.signal })
    const body: T | null = await res.json().catch((e) => {
      if (e instanceof SyntaxError) return null
      throw e
    })
    timer.signal.throwIfAborted()
    remaining(attempt)
    if (res.status === 408 || res.status === 504) throw new ApiError('upstream_timeout')
    return { res, body }
  } catch (e) {
    timer.signal.throwIfAborted()
    if (e instanceof ApiError) throw e
    // why the upstream could not be reached (DNS, TLS, reset…): host and error codes only, never the request
    const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } }
    console.warn(`[fetch] ${new URL(url).host} ${err?.name ?? ''} ${err?.cause?.code ?? ''} ${(err?.cause?.message ?? err?.message ?? '').slice(0, 120)}`)
    throw new ApiError('upstream_invalid')
  } finally {
    timer.dispose()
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
