import assert from 'node:assert/strict'
import test from 'node:test'
import { isolate } from './test-support.ts'

isolate({ ZHIHU_ACCESS_SECRET: 'fake', LLM_API_KEY: 'fake' })
const { app } = await import('./app.ts')

test('both routes forward ordinary 429s with bounded Retry-After; each query is sent once', async t => {
  const now = Date.UTC(2026, 10, 24)
  t.mock.timers.enable({ apis: ['Date'], now })
  let response: () => Response
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return response() })
  for (const [header, seconds] of [
    ['60', 60], [new Date(now + 12000).toUTCString(), 12], [undefined, 30], ['nonsense', 30],
    ['Tuesday, 24-Nov-26 00:00:12 GMT', 12], ['Tue Nov 24 00:00:12 2026', 12], ['Oops, 24 Nov 2026 00:00:12 GMT', 30],
    ['-1', 30], [new Date(now - 1000).toUTCString(), 30], ['601', 30], ['0', 0],
  ] as const) {
    for (const html of [true, false]) {
      const headers = new Headers()
      if (header !== undefined) headers.set('Retry-After', header)
      response = () => html ? new Response('<p>busy</p>', { status: 429, headers }) : Response.json({}, { status: 429, headers })
      for (const path of ['reply', 'candidates']) {
        const before = calls
        const body = path === 'reply' ? { answer: '五年' } : { names: ['杯子'] }
        const r = await app.request('/api/' + path, { method: 'POST', body: JSON.stringify(body) })
        assert.equal(r.status, 429)
        assert.equal(r.headers.get('Retry-After'), String(seconds))
        const data = await r.json()
        assert.equal(data.code, 'upstream_rate_limited')
        assert.equal(data.retryAfterSeconds, seconds)
        assert.equal(calls - before, path === 'reply' ? 1 : 2)
      }
    }
  }
  response = () => Response.json({ error: { type: 'insufficient_quota' } }, { status: 429 })
  const quota = await app.request('/api/reply', { method: 'POST', body: '{"answer":"五年"}' })
  assert.equal((await quota.json()).code, 'budget_exhausted')
})
