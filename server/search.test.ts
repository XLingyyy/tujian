import assert from 'node:assert/strict'
import test from 'node:test'
import { assertCode, deferred, flush, isolate, sample } from './test-support.ts'

isolate({ ZHIHU_ACCESS_SECRET: 'fake', SEARCH_ATTEMPTS_PER_WINDOW: '120' })
const { Semaphore, TtlCache } = await import('./util.ts')
const { findCandidates } = await import('./pipeline.ts')
const { searchZhihu } = await import('./zhihu.ts')
const response = (items: unknown[] = []) => Response.json({ Code: 0, Data: { Items: items } })
const item = (n: number) => ({ Url: sample(n).url, ContentText: sample(n).text, ContentType: 'Answer' })

test('continuation through the route delivers 16 + 16 + 8 unique candidates then completes', async t => {
  const { app } = await import('./app.ts')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const q = new URL(url).searchParams.get('Query')!
    const base = (q.includes('续查乙') ? 20 : 0) + (q.startsWith('关于') ? 0 : 10)
    calls++
    return response(Array.from({ length: 10 }, (_, i) => item(base + i)))
  })
  let names = ['续查甲', '续查乙']
  const exclude: string[] = []
  for (const [count, pending] of [[16, ['续查甲', '续查乙']], [16, ['续查乙']], [8, []]] as const) {
    const r = await app.request('/api/candidates', { method: 'POST', body: JSON.stringify({ names, exclude, matchMode: 'tiered-v1' }) })
    const data = await r.json()
    assert.equal(r.status, 200)
    assert.equal(data.candidates.length, count)
    for (const { id } of data.candidates) {
      assert.ok(!exclude.includes(id))
      exclude.push(id)
    }
    assert.deepEqual(data.searchMeta.continueNames, pending)
    names = data.searchMeta.continueNames
  }
  assert.equal(calls, 4)
})

test('one 429 retains candidates; replay retries only failed queries and tracks an untried second name', async t => {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const q = new URL(url).searchParams.get('Query')!
    calls.push(q)
    if (q === '恢复甲 经历 记忆' && calls.filter(x => x === q).length === 1) return new Response('busy', { status: 429 })
    if (q.includes('恢复乙')) return response([])
    const base = q.startsWith('关于') ? 0 : 10
    return response(Array.from({ length: 10 }, (_, i) => item(base + i)))
  })
  const names = ['恢复甲', '恢复乙']
  const first = await findCandidates(names, [], undefined, 'tiered-v1')
  assert.equal(first.candidates.length, 10)
  assert.equal(first.partial, true)
  assert.deepEqual(first.continueNames, names)
  const seen = first.candidates.map(c => c.id)
  const second = await findCandidates(first.continueNames, seen, undefined, 'tiered-v1')
  assert.equal(second.partial, false)
  assert.deepEqual(second.attemptedNames, ['恢复甲'])
  assert.deepEqual(second.continueNames, ['恢复乙'])
  assert.equal(second.candidates.length, 10)
  assert.ok(second.candidates.every(c => !seen.includes(c.id)))
  const last = await findCandidates(second.continueNames, [...seen, ...second.candidates.map(c => c.id)], undefined, 'tiered-v1')
  assert.equal(last.partial, false)
  assert.deepEqual(last.continueNames, [])
  assert.equal(calls.length, 5)
  assert.equal(calls.filter(q => q === '关于恢复甲 你有什么难忘的事').length, 1)
})
test('cache weight includes serialized metadata and UTF-8 query, preserves LRU, replacement and TTL', t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const value = [{ author: '很长的作者名', text: '短' }]
  const bytes = Buffer.byteLength('甲') + Buffer.byteLength(JSON.stringify(value))
  const cache = new TtlCache<typeof value>(10, 3, 2 * bytes)
  cache.set('甲', value)
  cache.set('乙', value)
  assert.deepEqual(cache.get('甲'), value)
  cache.set('丙', value)
  assert.equal(cache.get('乙'), undefined)
  cache.set('甲', value)
  cache.set('大', [...value, ...value, ...value])
  assert.deepEqual(cache.get('丙'), value)
  assert.deepEqual(cache.get('甲'), value)
  assert.equal(cache.get('大'), undefined)
  t.mock.timers.tick(10)
  assert.equal(cache.get('甲'), undefined)
  cache.set('丁', value)
  cache.set('戊', value)
  assert.deepEqual(cache.get('丁'), value)
  assert.deepEqual(cache.get('戊'), value)
})

test('search screens full titles and bodies before caching bounded posts; filtered-only is a success', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls++
    const unsafe = { ...item(80), ContentText: '文'.repeat(4000) + '轻<em>生</em>' }
    const fiction = { ...item(81), Title: '题'.repeat(201) + '小说' }
    if (decodeURIComponent(url).includes('全滤')) return response([unsafe, fiction])
    const offset = new URL(url).searchParams.get('Query')!.startsWith('关于') ? 0 : 8
    return response([unsafe, fiction, ...Array.from({ length: 8 }, (_, i) => ({
      ...item(offset + i), Title: '题'.repeat(400), ContentText: '文'.repeat(6000),
      AuthorName: '名'.repeat(200), AuthorAvatar: '图'.repeat(2048),
    }))])
  })
  const r = await findCandidates(['压缩'], [])
  assert.equal(r.candidates.length, 16)
  for (const c of r.candidates) {
    assert.equal(c.text.length, 3000)
    assert.equal(c.title.length, 200)
  }
  const postBytes = Buffer.byteLength(JSON.stringify({ label: '压缩', candidates: r.candidates }))
  assert.ok(postBytes < 3 * 1024 ** 2)
  t.diagnostic(`16-candidate POST ${postBytes} bytes; local test process RSS ${Math.round(process.memoryUsage.rss() / 1024 ** 2)} MiB`)
  assert.equal((await searchZhihu('关于压缩 你有什么难忘的事'))[0].text.length, 3000)
  assert.equal(calls, 2)
  assert.deepEqual(await searchZhihu('全滤'), [])
  assert.deepEqual(await searchZhihu('全滤'), [])
  assert.equal(calls, 3)
})

const time = (ms = 25000, signal?: AbortSignal) => ({ deadline: Date.now() + ms, signal })

test('FIFO slot handoff, peak two, full queue and expired/cancelled waiters never start', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const gate = new Semaphore(2, 2, 3000)
  const hold = deferred<void>()
  const order: number[] = []
  let active = 0, peak = 0
  const run = (n: number, scope = time()) => gate.run(scope, async () => {
    order.push(n)
    peak = Math.max(peak, ++active)
    if (n < 3) await hold.promise
    active--
  })
  const a = run(1), b = run(2), queued = run(3)
  const ctrl = new AbortController()
  const cancel = assert.rejects(run(4, time(10, ctrl.signal)), { name: 'AbortError' })
  await assertCode(run(5), 'server_busy')
  ctrl.abort()
  await cancel
  const expires = assertCode(run(6, time(200)), 'upstream_timeout')
  t.mock.timers.tick(200)
  await expires
  const last = run(7)
  hold.resolve()
  await Promise.all([a, b, queued, last])
  assert.equal(peak, 2)
  assert.deepEqual(order, [1, 2, 3, 7])
  await assertCode(run(8, time(0)), 'upstream_timeout')
  const slow = deferred<void>()
  const slots = [1, 2].map(() => gate.run(time(), () => slow.promise))
  const busy = assertCode(run(9), 'server_busy')
  t.mock.timers.tick(3000)
  await busy
  slow.resolve()
  await Promise.all(slots)
  assert.deepEqual(order, [1, 2, 3, 7])
})

test('identical lookups share two queries, exclude belongs to each subscriber, TTL is six hours', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return response([item(1), item(2)]) })
  const [first, second] = await Promise.all([
    findCandidates(['杯子'], [sample(1).url.split('?')[0]]),
    findCandidates(['杯子'], [sample(2).url.split('?')[0]]),
  ])
  assert.deepEqual(first.candidates.map(c => c.url), [sample(2).url])
  assert.deepEqual(second.candidates.map(c => c.url), [sample(1).url])
  assert.equal(calls, 2)
  t.mock.timers.tick(6 * 3600_000 - 1)
  await findCandidates(['杯子'], [])
  assert.equal(calls, 2)
  t.mock.timers.tick(1)
  await findCandidates(['杯子'], [])
  assert.equal(calls, 4)
})

test('a subscriber can leave, last subscriber cancels queued and in-flight work, query can restart', async t => {
  const calls: string[] = []
  const finishes: Array<() => void> = []
  let aborted = 0
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
    calls.push(new URL(url).searchParams.get('Query')!)
    finishes.push(() => resolve(response()))
    init.signal!.addEventListener('abort', () => { aborted++; reject(init.signal!.reason) }, { once: true })
  }))
  const a = new AbortController(), b = new AbortController()
  const first = assert.rejects(searchZhihu('shared', time(1000, a.signal)), { name: 'AbortError' })
  const second = searchZhihu('shared', time(25000, b.signal))
  const occupied = new AbortController()
  const cancelActive = assert.rejects(searchZhihu('held', time(25000, occupied.signal)))
  const queue = new AbortController()
  const waiting = [1, 2].map(() => assert.rejects(searchZhihu('queued', time(25000, queue.signal))))
  await flush()
  queue.abort()
  a.abort()
  await Promise.all([...waiting, first])
  assert.equal(aborted, 0)
  occupied.abort()
  await cancelActive
  await flush()
  assert.equal(aborted, 1)
  assert.deepEqual(calls, ['shared', 'held'])
  finishes[0]()
  await second
  const fresh = searchZhihu('queued')
  await flush()
  finishes.at(-1)!()
  await fresh
  assert.deepEqual(calls, ['shared', 'held', 'queued'])
})

test('partial success survives, empty plus error is an empty partial batch, all errors fail, errors are not cached, surplus is tracked', async t => {
  let calls = 0
  let good: unknown[] = [item(4)]
  let invalid = true
  let allFail = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls++
    const q = new URL(url).searchParams.get('Query')!
    return allFail || (invalid && q.startsWith('关于')) ? Response.json({}) : response(good)
  })
  const partial = await findCandidates(['一', '一'], [])
  assert.equal(partial.partial, true)
  assert.deepEqual(partial.attemptedNames, ['一'])
  assert.equal(partial.candidates.length, 1)
  good = []
  // one query answered (nothing), the other failed: not an error, an empty partial batch that keeps the name (2026-11-25)
  const empty = await findCandidates(['二'], [])
  assert.deepEqual([empty.candidates.length, empty.partial, empty.continueNames], [0, true, ['二']])
  allFail = true // nothing came back at all: that is still an error
  await assertCode(findCandidates(['三'], []), 'upstream_invalid')
  allFail = false
  invalid = false
  const before = calls
  assert.equal((await findCandidates(['二'], [])).partial, false)
  assert.equal(calls, before + 1)
  good = Array.from({ length: 18 }, (_, i) => item(i))
  const many = await findCandidates(['多', '跳过'], [])
  assert.deepEqual(many.attemptedNames, ['多'])
  assert.equal(many.candidates.length, 16)
  assert.equal(many.hasUndelivered, true)
})

test('30001 retries once, respects deadline during backoff and while reading response body', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let calls = 0
  const upstream = t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ Code: 30001 }) })
  const busy = assertCode(searchZhihu('busy'), 'zhihu_busy')
  await flush()
  t.mock.timers.tick(1500)
  await busy
  assert.equal(calls, 2)
  const timeout = assertCode(searchZhihu('short', time(100)), 'upstream_timeout')
  await flush()
  t.mock.timers.tick(100)
  await timeout
  t.mock.timers.tick(1500)
  await flush()
  assert.equal(calls, 3)
  upstream.mock.mockImplementation(async (_url, init) => new Response(new ReadableStream({
    start(controller) {
      init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason))
    },
  })))
  const body = assertCode(searchZhihu('slow body'), 'upstream_timeout')
  await flush()
  t.mock.timers.tick(10000)
  await body
})

test('a newcomer scheduled between release and wakeup cannot take the reserved slot', async () => {
  const gate = new Semaphore(2, 4, 3000)
  const first = deferred<void>(), second = deferred<void>()
  const order: number[] = []
  const run = (n: number) => gate.run(time(), () => {
    order.push(n)
    return n <= 2 ? first.promise : second.promise
  })
  const jobs = [1, 2, 3, 4].map(run)
  await flush()
  first.resolve()
  queueMicrotask(() => jobs.push(run(5)))
  await flush()
  assert.deepEqual(order, [1, 2, 3, 4])
  second.resolve()
  await Promise.all(jobs)
  assert.deepEqual(order, [1, 2, 3, 4, 5])
})

test('no upstream call when last subscriber aborts synchronously or deadline passes before dispatch', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return response() })
  const ctrl = new AbortController()
  const cancelled = assert.rejects(searchZhihu('立刻取消', time(10, ctrl.signal)))
  ctrl.abort()
  await cancelled
  const late = assertCode(searchZhihu('过期', time(10)), 'upstream_timeout')
  t.mock.timers.setTime(Date.now() + 11) // deliberately do not dispatch timeout callbacks yet
  await late
  assert.equal(calls, 0)
})

test('two names share one scan deadline; a slower subscriber cannot extend the first scan', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const finish = deferred<void>()
  const calls: string[] = []
  let aborted = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const q = new URL(url).searchParams.get('Query')!
    calls.push(q)
    if (q.includes('第一个')) {
      await finish.promise
      return response([item(1)])
    }
    return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => {
      aborted++
      reject(init.signal!.reason)
    }))
  })
  const scan = findCandidates(['第一个', '第二个'], [], time(1000))
  await flush()
  t.mock.timers.tick(900)
  finish.resolve()
  await flush()
  assert.equal(calls.length, 4)
  const ctrl = new AbortController()
  const other = assert.rejects(searchZhihu(calls[2], time(5000, ctrl.signal)))
  t.mock.timers.tick(100)
  const result = await scan
  assert.equal(result.partial, true)
  assert.equal(result.candidates.length, 1)
  assert.deepEqual(result.attemptedNames, ['第一个', '第二个'])
  assert.equal(aborted, 1)
  ctrl.abort()
  await other
  assert.equal(aborted, 2)
  assert.equal(calls.length, 4)
})
