import assert from 'node:assert/strict'
import test from 'node:test'
import { isolate } from './test-support.ts'

const REDIRECT = 'https://demo.aiworks.site/'
isolate({ ZHIHU_OAUTH_APP_ID: 'app-1', ZHIHU_OAUTH_APP_KEY: 'secret-key-1', ZHIHU_OAUTH_REDIRECT_URI: REDIRECT, LLM_API_KEY: 'fake' })
const { app } = await import('./app.ts')
const { config } = await import('./config.ts')
const login = (body: unknown) => app.request('/api/auth/login', { method: 'POST', body: JSON.stringify(body) })
// uid above 2^53 on purpose: it must not be needed (or mangled) anywhere
const PROFILE = '{"uid":969570047710216200,"hash_id":"0e4f7a","fullname":"合成用户","headline":"一句话","avatar_path":"https://picx.zhimg.com/a.jpg","email":"x@y.z","phone_no":"123"}'

test('health publishes the authorize URL only when login is configured', async () => {
  const health = await (await app.request('/api/health')).json()
  const url = new URL(health.oauth.authorizeUrl)
  assert.equal(url.origin + url.pathname, 'https://openapi.zhihu.com/authorize')
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT)
  assert.equal(url.searchParams.get('app_id'), 'app-1')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.ok(!JSON.stringify(health).includes('secret-key-1'))
  const saved = config.oauthAppKey
  try {
    config.oauthAppKey = ''
    assert.ok(!('oauth' in await (await app.request('/api/health')).json()))
    const r = await login({ code: 'abc' })
    assert.equal(r.status, 503)
    assert.equal((await r.json()).code, 'service_unavailable')
  } finally { config.oauthAppKey = saved }
})

test('login swaps the code server-side and returns the public profile only', async t => {
  const calls: { url: string; init: RequestInit }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    if (url.endsWith('/access_token')) return Response.json({ code: 20000, access_token: 'tok-xyz', token_type: 'Bearer', expires_in: 3600 })
    return new Response(PROFILE, { headers: { 'Content-Type': 'application/json' } })
  })
  const r = await login({ code: 'code+/=1' })
  assert.equal(r.status, 200)
  const raw = await r.text()
  assert.deepEqual(JSON.parse(raw), { ok: true, user: { id: '0e4f7a', name: '合成用户', avatar: 'https://picx.zhimg.com/a.jpg', headline: '一句话' } })
  for (const secret of ['tok-xyz', 'secret-key-1', 'x@y.z', '123', '969570047710216']) assert.ok(!raw.includes(secret), secret)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://openapi.zhihu.com/access_token')
  assert.equal(calls[0].init.method, 'POST')
  const form = new URLSearchParams(String(calls[0].init.body))
  assert.deepEqual(Object.fromEntries(form), { app_id: 'app-1', app_key: 'secret-key-1', grant_type: 'authorization_code', redirect_uri: REDIRECT, code: 'code+/=1' })
  assert.equal(calls[1].url, 'https://openapi.zhihu.com/user')
  assert.equal(new Headers(calls[1].init.headers).get('Authorization'), 'Bearer tok-xyz')
})

test('fields wrapped in a data envelope are read too', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/access_token')
    ? Response.json({ code: 20000, data: { access_token: 'tok-env' } })
    : new Response(`{"code":20000,"data":${PROFILE}}`))
  const r = await login({ code: 'abc' })
  assert.equal(r.status, 200)
  assert.equal((await r.json()).user.name, '合成用户')
})

test('refused codes, broken profiles and bad input fail without a session', async t => {
  let token: unknown = { code: 40001, msg: 'invalid code' }
  let profile = PROFILE
  let profileStatus = 200
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url.endsWith('/access_token') ? Response.json(token) : new Response(profile, { status: profileStatus }))
  const fails = async (body: unknown, code: string, status: number) => {
    const r = await login(body)
    assert.equal(r.status, status)
    const json = await r.json()
    assert.equal(json.ok, false)
    assert.equal(json.code, code)
    assert.ok(!('user' in json))
  }
  await fails({ code: 'abc' }, 'login_failed', 400)
  token = { access_token: 'tok' }
  for ([profile, profileStatus] of [['{"code":404,"data":"User don\'t exist"}', 200], [PROFILE, 401], ['not json', 200]] as const) {
    await fails({ code: 'abc' }, 'login_failed', 400)
  }
  for (const body of [{}, { code: '' }, { code: 'a b' }, { code: 7 }, { code: 'x'.repeat(513) }]) await fails(body, 'invalid_request', 400)
})

test('login stays available while lookups are paused', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url.endsWith('/access_token') ? Response.json({ access_token: 'tok' }) : new Response(PROFILE))
  const saved = { ...config }
  try {
    config.paused = true
    config.requireLive = true
    assert.equal((await login({ code: 'abc' })).status, 200)
  } finally { Object.assign(config, saved) }
})
