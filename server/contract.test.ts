import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { isolate, sample } from './test-support.ts'

const dir = isolate({ IP_REQUEST_LIMIT: '5' })
const { app } = await import('./app.ts')
const { config } = await import('./config.ts')
function post(path: string, body: unknown, ip = path) {
  return app.request('/api/' + path, { method: 'POST', headers: { 'X-Real-IP': ip }, body: JSON.stringify(body) })
}
const image = 'data:image/jpeg;base64,YQ=='
test('AiWorks build accepts a plain HTTPS origin and preserves a custom port', async () => {
  const { apiOrigin } = await import(new URL('../scripts/aiworks-api.mjs', import.meta.url).href)
  assert.equal(apiOrigin(), 'https://tujian-349660-7-1534928479.sh.run.tcloudbase.com')
  for (const origin of ['https://example.test', 'https://[::1]:8443']) {
    assert.equal(apiOrigin(origin), origin)
    assert.equal(apiOrigin(origin + '/'), origin)
    assert.equal(new URL(apiOrigin(origin) + '/api/health').pathname, '/api/health')
  }
  for (const value of ['', 'https://', 'http://example.test', 'https://not a domain', 'https://user:pass@example.test',
    ...['/api', '?draft=1', '#preview', '?', '#'].map(s => 'https://example.test' + s)]) {
    assert.throws(() => apiOrigin(value), /HTTPS/)
  }
})
test('offline old four POSTs, both chat formats and naked health even at full venue IP limit', async () => {
  const health = await (await app.request('/api/health')).json()
  assert.deepEqual(Object.keys(health).sort(), ['llm', 'mockObjects', 'models', 'zhihu'])
  assert.deepEqual(health.mockObjects, ['杯子'])
  const identify = await (await post('identify', { image, hint: '杯子' }, 'venue')).json()
  assert.equal(identify.ok, true)
  const search = await (await post('candidates', { names: identify.queryNames, exclude: [] }, 'venue')).json()
  assert.deepEqual(Object.keys(search).sort(), ['candidates', 'ok', 'queries', 'searchMeta', 'usedName'])
  assert.deepEqual(search.searchMeta, { attemptedNames: ['杯子'], partial: false, hasUndelivered: false })
  const card = await (await post('pick', { candidates: search.candidates, label: identify.label, names: identify.queryNames }, 'venue')).json()
  assert.equal(card.story.url, sample().url)
  assert.ok(sample().text.includes(card.story.excerpt))
  for (const data of [{ question: card.question, answer: '五年' }, { turns: [{ by: 'user', text: '五年' }] }]) {
    assert.equal((await (await post('reply', data, 'venue')).json()).memoryNote, '五年')
  }
  const full = await post('candidates', { names: ['杯子'] }, 'venue')
  assert.equal(full.status, 429)
  assert.ok((await full.json()).retryAfterSeconds > 0)
  assert.deepEqual(await (await app.request('/api/health', { headers: { 'X-Real-IP': 'venue' } })).json(), health)
})

test('required live dependencies and operator pause guard all four routes; health remains readable', async t => {
  t.mock.method(globalThis, 'fetch', async () => { assert.fail('configuration errors must precede upstream calls') })
  const saved = { ...config }
  try {
    config.requireLive = true
    for (const [llm, zhihu] of [['fake', ''], ['', 'fake'], ['', ''], ['fake', 'fake']]) {
      config.llmKey = llm
      config.zhihuSecret = zhihu
      config.paused = !!llm && !!zhihu
      for (const path of ['identify', 'candidates', 'pick', 'reply']) {
        const r = await post(path, {})
        assert.equal(r.status, 503)
        assert.equal((await r.json()).code, 'service_unavailable')
      }
      const h = await (await app.request('/api/health')).json()
      assert.equal(h.llm, llm ? 'live' : 'mock')
      assert.equal(h.zhihu, zhihu ? 'live' : 'mock')
    }
    config.paused = false
    assert.equal((await post('pick', { label: '杯子', candidates: [] })).status, 200)
  } finally { Object.assign(config, saved) }
})

test('partial search header is visible across origins and includes partial status in the successful JSON', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const q = new URL(url).searchParams.get('Query')!
    return q.startsWith('关于') ? Response.json({}) : Response.json({ Code: 0, Data: { Items: [{ Url: sample().url, ContentText: sample().text }] } })
  })
  config.zhihuSecret = 'fake'
  try {
    const r = await app.request('/api/candidates', { method: 'POST', headers: { Origin: 'https://demo.aiworks.site' }, body: '{"names":["部分"]}' })
    assert.equal(r.headers.get('X-Search-Partial'), '1')
    assert.match(r.headers.get('Access-Control-Expose-Headers')!, /X-Search-Partial/i)
    const result = await r.json()
    assert.equal(result.candidates.length, 1)
    assert.deepEqual(result.searchMeta, { attemptedNames: ['部分'], partial: true, hasUndelivered: false })
  } finally { config.zhihuSecret = '' }
})

test('pack checker parses Node dotenv syntax and process-only or shadowed secrets without printing values', () => {
  const checker = new URL('../scripts/leak-check.mjs', import.meta.url).href
  const root = join(dir, 'pack')
  const out = join(root, 'out')
  mkdirSync(root)
  const values = ['test-quoted-123#abc', 'test-export-234', 'test-injected-345', 'test-override-456']
  writeFileSync(join(root, '.env'), 'LLM_API_KEY="' + values[0] + '" # trailing comment\nexport OTHER_TOKEN=' + values[1] + ' # stripped\n')
  for (const [i, value] of ['', ...values].entries()) {
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'app.js'), value || 'clean')
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { checkAndReport } from ${JSON.stringify(checker)}; checkAndReport(process.argv[1],process.argv[2],'ok')`, root, out],
      { encoding: 'utf8', env: { ...process.env, LLM_API_KEY: values[3], ZHIHU_ACCESS_SECRET: values[2] } })
    assert.equal(r.status, i ? 1 : 0)
    assert.equal(existsSync(out), !i)
    if (i) assert.ok(r.stderr.includes(['', 'LLM_API_KEY', 'OTHER_TOKEN', 'ZHIHU_ACCESS_SECRET', 'LLM_API_KEY'][i]))
    for (const secret of values) assert.ok(!(r.stdout + r.stderr).includes(secret))
  }
})

test('fixtures builder creates missing parents from a synthetic sample', () => {
  const script = fileURLToPath(new URL('../scripts/build_fixtures.py', import.meta.url))
  const src = join(dir, 'samples.json'), dst = join(dir, 'new', 'nested', 'fixtures.json')
  writeFileSync(src, JSON.stringify({ samples: [{ experiment: 'main', object: '杯子', canonical_url: sample().id,
    url: sample().url, original_text: sample().text, usable_story: true, variants: [{ query_type: 2 }] }] }))
  const proc = spawnSync('python', ['-I', script, src, dst], { encoding: 'utf8' })
  assert.equal(proc.status, 0, proc.stderr)
  assert.equal(JSON.parse(readFileSync(dst, 'utf8')).objects['杯子'][0].live, true)
})

test('old live scan and reply work end to end with synthetic upstreams and preserve original attribution', async t => {
  const saved = { ...config }
  Object.assign(config, { requireLive: true, llmKey: 'fake', zhihuSecret: 'fake' })
  const candidate = sample(42)
  let modelCalls = 0, searchCalls = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (new URL(url).hostname === 'developer.zhihu.com') {
      searchCalls++
      return Response.json({ Code: 0, Data: { Items: [{ Url: candidate.url, Title: candidate.title,
        AuthorName: '样本作者', ContentText: candidate.text, ContentType: 'Answer' }] } })
    }
    const output = [
      { kind: 'object', queryNames: ['杯子'] },
      { verdicts: [{ id: 'c1', type: 'E', usable: true }], chosen: 'c1', excerpt: candidate.text, note: '杯子还在。', question: '用了多久？' },
      { reply: '记下了。', ask: '', memoryNote: '杯子用了五年' },
    ][modelCalls++]
    return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] })
  })
  try {
    const id = await (await post('identify', { image }, 'live')).json()
    const c = await (await post('candidates', { names: id.queryNames }, 'live')).json()
    const p = await (await post('pick', { label: id.label, candidates: c.candidates }, 'live')).json()
    assert.equal(p.story.author, '样本作者')
    assert.equal(p.story.url, candidate.url)
    assert.ok(candidate.text.includes(p.story.excerpt))
    const r = await (await post('reply', { question: p.question, answer: '五年' }, 'live')).json()
    assert.equal(r.memoryNote, '杯子用了五年')
  } finally { Object.assign(config, saved) }
  assert.equal(modelCalls, 3)
  assert.equal(searchCalls, 2)
})
