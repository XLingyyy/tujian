import type { Candidate } from '../shared/types.ts'
import { config } from './config.ts'
import { Semaphore, TtlCache, cleanText, fetchJson, sleep } from './util.ts'

const SEARCH_URL = 'https://developer.zhihu.com/api/v1/content/zhihu_search'

// Research round 5: 2 concurrent OK, 3 concurrent -> 30001. Results were identical
// after 1h, so caching per query is safe and saves quota (5000 searches/day).
const gate = new Semaphore(2)
const cache = new TtlCache<Candidate[]>(6 * 3600_000, 1000)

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

async function callOnce(query: string): Promise<Candidate[]> {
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
    10_000,
  )
  if (!body) throw new ZhihuError(`HTTP ${res.status}`, res.status)
  if (body.Code !== 0) throw new ZhihuError(body.Message ?? 'zhihu error', body.Code ?? 'unknown')
  return (body.Data?.Items ?? []).map(normalize).filter((c): c is Candidate => c !== null)
}

/** Search Zhihu (count 10) with cache, a global concurrency gate and one retry on rate limit. */
export async function searchZhihu(query: string): Promise<Candidate[]> {
  const hit = cache.get(query)
  if (hit) return hit
  const items = await gate.run(async () => {
    try {
      return await callOnce(query)
    } catch (e) {
      if (e instanceof ZhihuError && e.code === 30001) {
        await sleep(1500)
        return await callOnce(query)
      }
      throw e
    }
  })
  cache.set(query, items)
  return items
}
