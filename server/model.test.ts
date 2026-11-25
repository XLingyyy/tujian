import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { assertCode, deferred, flush, isolate, modelResponse, sample } from './test-support.ts'

isolate({ LLM_API_KEY: 'fake', ZHIHU_ACCESS_SECRET: 'fake', MODEL_CONCURRENCY: '1', MODEL_QUEUE_LIMIT: '1',
  IDENTIFY_ADMISSION_LIMIT: '1', SEARCH_ATTEMPTS_PER_WINDOW: '2', MODEL_ATTEMPTS_PER_WINDOW: '2', REQUIRE_LIVE: '1' })
const { chatJson } = await import('./llm.ts')
const { app } = await import('./app.ts')
const { AttemptBudget, IpLimiter } = await import('./limits.ts')

let start = Date.UTC(2026, 10, 1)
function clock(t: TestContext) {
  start += 86400000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
}
const chat = (signal?: AbortSignal, ms = 40000) => chatJson('test', [], { time: { deadline: Date.now() + ms, signal } })
const post = (route: string, body: unknown, ip: string) => app.request('/api/' + route, {
  method: 'POST', headers: { 'X-Real-IP': ip, 'Content-Type': 'application/json', Origin: 'https://demo.aiworks.site' }, body: JSON.stringify(body),
})

test('queued cancellation costs zero, queue full fails immediately, failed attempts release capacity', async t => {
  clock(t)
  const hold = deferred<Response>()
  let calls = 0
  t.mock.method(globalThis, 'fetch', () => ++calls === 1 ? hold.promise : Promise.resolve(modelResponse('{}')))
  const active = chat()
  const ctrl = new AbortController()
  const queued = assert.rejects(chat(ctrl.signal), { name: 'AbortError' })
  await assertCode(chat(), 'server_busy')
  ctrl.abort()
  await queued
  hold.resolve(modelResponse('{}'))
  await active
  await chat()
  await assertCode(chat(), 'rate_limited')
  assert.equal(calls, 2)
})

test('20s timeout counts once, malformed retry shares original deadline', async t => {
  clock(t)
  let calls = 0
  const upstream = t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    calls++
    return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
  })
  const timeout = assertCode(chat(), 'upstream_timeout')
  await flush()
  t.mock.timers.tick(20000)
  await timeout
  upstream.mock.mockImplementation(async () => { calls++; return modelResponse('{}') })
  await chat()
  await assertCode(chat(), 'rate_limited')
  assert.equal(calls, 2)
  t.mock.timers.tick(60000)
  upstream.mock.mockImplementation(async (_url: string, init: RequestInit) => {
    calls++
    if (calls === 3) { t.mock.timers.tick(19000); return modelResponse('broken') }
    return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
  })
  const total = assertCode(chat(undefined, 25000), 'upstream_timeout')
  await flush()
  t.mock.timers.tick(6000)
  await total
  assert.equal(calls, 4)
})

test('bad JSON then valid without usage costs twice, explicit provider quota costs once without replay', async t => {
  clock(t)
  let calls = 0
  const upstream = t.mock.method(globalThis, 'fetch', async () => modelResponse(++calls === 1 ? 'bad' : '{"ok":true}'))
  assert.deepEqual(await chat(), { ok: true })
  await assertCode(chat(), 'rate_limited')
  assert.equal(calls, 2)
  t.mock.timers.tick(60000)
  upstream.mock.mockImplementation(async () => { calls++; return Response.json({ error: { code: 402 } }, { status: 402 }) })
  await assertCode(chat(), 'budget_exhausted')
  upstream.mock.mockImplementation(async () => { calls++; return modelResponse('{}') })
  await chat()
  assert.equal(calls, 4)
})

test('separate IPs and all model routes share budget, oversized or excess images never enter JSON parsing', async t => {
  clock(t)
  let calls = 0
  const hold = deferred<Response>()
  t.mock.method(globalThis, 'fetch', () => ++calls === 1 ? hold.promise : Promise.resolve(modelResponse('{"reply":"好","ask":"","memoryNote":""}')))
  const image = 'data:image/jpeg;base64,YQ=='
  const identify = post('identify', { image, images: [image, image], note: '自己的杯子' }, 'a')
  await flush()
  const extra = await post('identify', null, 'b')
  assert.equal(extra.status, 503)
  assert.equal((await extra.json()).code, 'server_busy')
  const reply = post('reply', { label: '杯子', question: '多久了？', answer: '五年' }, 'b')
  await flush()
  hold.resolve(modelResponse('{"kind":"object","queryNames":["杯子"]}'))
  assert.equal((await (await identify).json()).label, '杯子')
  assert.equal((await (await reply).json()).reply, '好')
  const pick = await post('pick', { label: '杯子', candidates: [sample()] }, 'c')
  assert.equal(pick.status, 429)
  assert.equal((await pick.json()).retryAfterSeconds, 60)
  assert.equal(pick.headers.get('Retry-After'), '60')
  assert.match(pick.headers.get('Access-Control-Expose-Headers')!, /Retry-After/i)
  assert.equal(calls, 2)
  assert.equal((await app.request('/api/health')).status, 200)
  assert.equal(await (await app.request('/')).text(), 'offline collection')
  const huge = await app.request('/api/identify', { method: 'POST', body: 'x', headers: { 'Content-Length': String(4 * 1024 * 1024) } })
  assert.equal(huge.status, 413)
})

test('daily attempt limit resets at Beijing midnight and idle IP buckets expire', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 1, 15, 59, 58) })
  const budget = new AttemptBudget(1000, 10, 1)
  budget.take()
  assert.throws(() => budget.take(), { code: 'budget_exhausted', retryAfterSeconds: 2 })
  t.mock.timers.tick(2000)
  budget.take()
  const limiter = new IpLimiter(500, 1)
  limiter.take('gone')
  assert.throws(() => limiter.take('gone'), { code: 'rate_limited', retryAfterSeconds: 1 })
  t.mock.timers.tick(500)
  limiter.take('new')
  assert.equal(limiter['hits'].has('gone'), false)
})

test('invalid reply structure and its retry use two attempts and the original route deadline', async t => {
  clock(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (++calls === 1) {
      t.mock.timers.tick(15000)
      return modelResponse('{}')
    }
    return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
  })
  const { config } = await import('./config.ts')
  const deadline = config.modelDeadlineMs
  config.modelDeadlineMs = 25000
  try {
    const pending = post('reply', { answer: '五年' }, 'reply-deadline')
    await flush()
    assert.equal(calls, 2)
    t.mock.timers.tick(10000)
    assert.equal((await (await pending).json()).code, 'upstream_timeout')
    await assertCode(chat(), 'rate_limited')
    assert.equal(calls, 2)
  } finally { config.modelDeadlineMs = deadline }
})

test('shared search, cache hits and a 30001 retry consume precisely two attempts', async t => {
  clock(t)
  const { searchZhihu } = await import('./zhihu.ts')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json(++calls === 1 ? { Code: 30001 } : { Code: 0, Data: { Items: [] } }))
  const searches = Promise.all([searchZhihu('共享'), searchZhihu('共享')])
  await flush()
  t.mock.timers.tick(1500)
  await searches
  await searchZhihu('共享')
  await assertCode(searchZhihu('另一种'), 'rate_limited')
  assert.equal(calls, 2)
  t.mock.timers.tick(60000)
  await searchZhihu('另一种')
  assert.equal(calls, 3)
})

test('unreadable provider envelope and HTTP gateway timeout do not replay the paid request', async t => {
  clock(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => new Response('gateway', { status: ++calls === 1 ? 200 : 504 }))
  await assertCode(chat(), 'upstream_invalid')
  await assertCode(chat(), 'upstream_timeout')
  assert.equal(calls, 2)
})
