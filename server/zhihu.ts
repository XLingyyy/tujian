import type { Candidate } from '../shared/types.ts'
import { hasCandidateFields, prepareCandidate } from './candidate.ts'
import { config } from './config.ts'
import { ApiError, upstreamRateLimit } from './errors.ts'
import { AttemptBudget } from './limits.ts'
import { Semaphore, TtlCache, cleanText, fetchJson, remaining, timedSignal, untilAbort, type RequestTime } from './util.ts'

const SEARCH_URL = 'https://developer.zhihu.com/api/v1/content/zhihu_search'

// Research round 5: 2 concurrent OK, 3 concurrent -> 30001. Results were identical
// after 1h, so caching per query is safe and saves quota (5000 searches/day).
const gate = new Semaphore(2, config.searchQueue, config.queueWaitMs)
const attempts = new AttemptBudget(config.windowMs, config.searchBurst, config.searchDaily)
const cache = new TtlCache<Candidate[]>(6 * 3600_000, 1000, config.searchCacheBytes)

interface RawItem {
  Title?: string
  ContentType?: string
  ContentID?: string
  ContentText?: string
  Url?: string
  CommentCount?: number
  VoteUpCount?: number
  AuthorName?: string
  AuthorAvatar?: string
  EditTime?: number
}

export class ZhihuError extends Error {
  constructor(
    message: string,
    public code: number | string,
  ) {
    super(message)
  }
}

export function normalize(it: RawItem): Candidate | null {
  if (!it.Url || !it.ContentText) return null
  const url = it.Url
  return {
    id: url.split('?')[0],
    url,
    title: cleanText(it.Title ?? '').replace(/ - 知乎$/, ''),
    text: cleanText(it.ContentText),
    author: (it.AuthorName ?? '').trim(),
    avatar: it.AuthorAvatar ?? '',
    votes: it.VoteUpCount ?? 0,
    comments: it.CommentCount ?? 0,
    contentType: it.ContentType ?? '',
    editTime: it.EditTime ?? 0,
  }
}

async function callOnce(query: string, time: RequestTime): Promise<Candidate[]> {
  const u = new URL(SEARCH_URL)
  u.searchParams.set('Query', query)
  u.searchParams.set('Count', '10')
  const { res, body } = await fetchJson<{ Code?: number; Message?: string; Data?: { Items?: RawItem[] } }>(
    u.toString(),
    {
      headers: {
        Authorization: `Bearer ${config.zhihuSecret}`,
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
        'Content-Type': 'application/json',
      },
    },
    time, config.searchAttemptMs, () => attempts.take(),
  )
  if (body?.Code === 30001) throw new ZhihuError('知乎搜索繁忙', 30001)
  if (res.status === 429) throw upstreamRateLimit(res.headers)
  if (!res.ok || body?.Code !== 0 || !Array.isArray(body.Data?.Items)) throw new ApiError('upstream_invalid')
  try {
    const items = body.Data.Items.map(normalize).filter(hasCandidateFields)
    if (body.Data.Items.length && !items.length) throw new ApiError('upstream_invalid')
    return items.map(prepareCandidate).filter((c): c is Candidate => c !== null)
  } catch {
    throw new ApiError('upstream_invalid')
  }
}

async function runQuery(query: string, time: RequestTime, subscribers: Map<AbortSignal, number>) {
  const attempt = () => gate.run(time, () => {
    const now = Date.now()
    if (![...subscribers].some(([signal, deadline]) => !signal.aborted && deadline > now)) throw new ApiError('upstream_timeout')
    return callOnce(query, time)
  })
  try {
    return await attempt()
  } catch (e) {
    if (!(e instanceof ZhihuError) || e.code !== 30001) throw e
  }
  const delay = 1500
  if (remaining(time) <= delay) throw new ApiError('upstream_timeout')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await untilAbort(new Promise<void>(resolve => { timer = setTimeout(resolve, delay) }), time.signal!)
  } finally {
    clearTimeout(timer)
  }
  try {
    return await attempt()
  } catch (e) {
    if (e instanceof ZhihuError && e.code === 30001) throw new ApiError('zhihu_busy')
    throw e
  }
}

interface PendingQuery {
  controller: AbortController
  work: Promise<Candidate[]>
  subscribers: Map<AbortSignal, number>
}
const pending = new Map<string, PendingQuery>()

/** Each scan has its own deadline and cancellation. Only the last departure cancels shared work. */
export async function searchZhihu(query: string, time: RequestTime = { deadline: Date.now() + config.searchDeadlineMs }) {
  remaining(time)
  const hit = cache.get(query)
  if (hit) return hit
  const subscriber = timedSignal(time)
  let job = pending.get(query)
  if (!job) {
    const controller = new AbortController()
    const subscribers = new Map<AbortSignal, number>()
    const work = runQuery(query, { signal: controller.signal, deadline: Date.now() + config.searchDeadlineMs }, subscribers)
      .then(items => {
        controller.signal.throwIfAborted()
        cache.set(query, items)
        return items
      })
      .finally(() => {
        if (pending.get(query)?.controller === controller) pending.delete(query)
      })
    job = { controller, work, subscribers }
    pending.set(query, job)
  }
  job.subscribers.set(subscriber.signal, time.deadline)
  const leave = () => {
    job.subscribers.delete(subscriber.signal)
    if (!job.subscribers.size && pending.get(query) === job) {
      pending.delete(query)
      job.controller.abort()
    }
  }
  subscriber.signal.addEventListener('abort', leave, { once: true })
  try {
    const items = await untilAbort(job.work, subscriber.signal)
    remaining(time)
    return items
  } finally {
    subscriber.signal.removeEventListener('abort', leave)
    subscriber.dispose()
    leave()
  }
}
