import assert from 'node:assert/strict'
import test from 'node:test'
import { assertCode, isolate, modelResponse, sample } from './test-support.ts'

isolate({ LLM_API_KEY: 'fake' })
const { pick } = await import('./pipeline.ts')
const { readCandidates } = await import('./candidate.ts')
const { fallbackExcerpt, trimExcerpt, verifyExcerpt } = await import('./excerpt.ts')
const { app } = await import('./app.ts')

const verdict = { id: 'c1', usable: true, type: 'E' }
const source = sample()
const valid = { chosen: 'c1', verdicts: [verdict], excerpt: source.text, note: '杯盖还留着。', question: '什么时候买的？' }
test('fallback window keeps the complete name and both ends on code-point boundaries', async t => {
  for (const at of [20, 119, 120, 159, 300]) {
    for (const name of ['保温杯', '杯😀', '十'.repeat(59) + '。']) {
      const text = '前'.repeat(at) + name + '后'.repeat(140)
      const e = fallbackExcerpt(text, ['', name.slice(0, 1), name])
      assert.ok(text.includes(e.text) && e.text.includes(name))
      assert.ok(e.text.length <= 120)
    }
  }
  const emoji = '前'.repeat(100) + '😀' + '前'.repeat(57) + '保温杯' + '后'.repeat(200)
  const e = fallbackExcerpt(emoji, ['保温杯'])
  assert.ok(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(e.text))
  assert.ok(e.text.includes('保温杯'))
  assert.equal(fallbackExcerpt(emoji, ['无命中']).text, emoji.slice(0, 120))
  assert.equal(fallbackExcerpt('上一句。\n这次带了保温杯。', ['保温杯']).text, '这次带了保温杯。')
  const quote = '那天我们一直走到山脚才坐下来一起吃午饭。'
  t.mock.method(globalThis, 'fetch', async () => modelResponse(JSON.stringify({ ...valid, excerpt: quote })))
  const card = await pick('保温杯', [], [{ ...source, text: '保温杯。' + '前'.repeat(300) + quote }])
  assert.equal(card.story?.excerpt, quote)
  assert.equal(card.story?.excerptSource, 'model')
})

test('song comparisons fold case and full-width characters while keeping the original excerpt', async t => {
  const { mentionsSong } = await import('./pipeline.ts')
  let excerpt = ''
  t.mock.method(globalThis, 'fetch', async () => modelResponse(JSON.stringify({ ...valid, excerpt })))
  for (const spelling of ['FADED', 'faded', 'Ｆａｄｅｄ', 'Faded']) {
    excerpt = `那天第一次听《${spelling}》，我在学校门口等朋友。`
    const r = await pick('Faded', ['甲的《Faded》'], [{ ...source, text: excerpt }], '', 'song')
    assert.equal(r.story?.excerpt, excerpt)
  }
  for (const [title, text, expected] of [
    ['重逢', '那天听的歌是重逢。', true], ['重逢', '我们终于重逢了。', false],
    ['Faded', '我听《Faded Love》', false], ['Fade', '那次听 Faded。', false],
    ['Faded', '我听 Fa ded。', false], ['Faded', '我听 Fa-ded。', false],
  ] as const) assert.equal(mentionsSong({ ...source, text }, title), expected)
})
test('picker requires the exact complete set of IDs, field types and an explicit choice', async t => {
  let raw: unknown
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return modelResponse(JSON.stringify(raw)) })
  for (const invalid of [
    { chosen: undefined }, { chosen: '1' }, { chosen: 'c01' }, { chosen: 'c2' }, { chosen: ' c1 ' },
    { verdicts: [] }, { verdicts: [null] }, { verdicts: [{ ...verdict, id: 'c2' }] },
    { verdicts: [{ ...verdict, usable: 'true' }] }, { verdicts: [{ ...verdict, type: 'A' }] },
    { chosen: null, question: 12 }, { excerpt: 18 }, { note: {} }, { question: null },
  ]) {
    raw = { ...valid, ...invalid }
    const before = calls
    await assertCode(pick('杯子', [], [source]), 'upstream_invalid')
    assert.equal(calls - before, 2)
  }
  raw = { ...valid, verdicts: [verdict, verdict] }
  await assertCode(pick('杯子', [], [source, sample(2)]), 'upstream_invalid')
  for (const result of [
    { chosen: null, verdicts: [verdict] },
    { ...valid, verdicts: [{ ...verdict, usable: false }] },
    { ...valid, verdicts: [{ ...verdict, type: 'P' }] },
  ]) {
    raw = result
    const before = calls
    const r = await pick('杯子', [], [source])
    assert.equal(r.story, null)
    assert.equal(r.checked, 1)
    assert.equal(calls, before + 1)
  }
  const before = calls
  assert.equal((await pick('杯子', [], [])).checked, 0)
  assert.equal(calls, before)
})

test('verbatim slices at 120/160, complete sentence, source end, comma, newline and emoji boundaries', () => {
  for (const n of [119, 120, 121]) {
    const text = '甲'.repeat(n)
    const e = fallbackExcerpt(text, [])
    assert.ok(text.includes(e.text))
    assert.equal(e.truncated, n > 120)
    assert.equal(e.text.length, Math.min(n, 120))
  }
  for (const n of [159, 160, 161]) {
    const text = '乙'.repeat(n)
    const e = trimExcerpt(verifyExcerpt(text, text)!)
    assert.ok(text.includes(e.text))
    assert.equal(e.truncated, n > 160)
    assert.equal(e.shortened, n > 160)
  }
  const cases = [
    ['甲'.repeat(119) + '。乙', false],
    ['甲'.repeat(119) + '\n乙', false],
    ['甲'.repeat(119) + '😀乙', true],
  ] as const
  for (const [text, truncated] of cases) {
    const e = fallbackExcerpt(text, [])
    assert.ok(text.includes(e.text))
    assert.ok(!e.text.endsWith('\ud83d'))
    assert.equal(e.truncated, truncated)
  }
  const loose = '我把杯子放在窗边，\n每天路过都能看见它。'
  assert.equal(verifyExcerpt(loose.replace('，\n', '。'), loose)?.text, loose)
  const comma = '甲'.repeat(100) + '，' + '乙'.repeat(80)
  const e = trimExcerpt(verifyExcerpt(comma, comma)!)
  assert.equal(e.truncated, true)
  assert.ok(comma.includes(e.text))
})

test('final story uses neutral note on actual shortening and mechanical fallback', async t => {
  let raw = valid
  t.mock.method(globalThis, 'fetch', async () => modelResponse(JSON.stringify(raw)))
  for (const [text, excerpt, neutral, truncated, src] of [
    [source.text, source.text, false, false, 'model'],
    [source.text, source.text.replaceAll('。', '！'), false, false, 'model'],
    ['前'.repeat(117) + '。' + '后'.repeat(75) + '妹妹。', '', true, false, 'model'],
    ['甲'.repeat(197), '', true, true, 'model'],
    ['乙'.repeat(121), '我记错了原文', true, true, 'fallback'],
    ['丙'.repeat(120), '没有抄对', true, false, 'fallback'],
  ] as const) {
    raw = { ...valid, note: '妹妹收到了杯子。', excerpt: excerpt || text }
    const { story, note } = await pick('杯子', [], [{ ...source, text }])
    assert.ok(story && text.includes(story.excerpt))
    assert.equal(story.excerptSource, src)
    assert.equal(story.excerptTruncated, truncated || undefined)
    assert.equal(note, neutral ? '有人这样记得杯子。' : raw.note)
    assert.equal(story.url, source.url)
    assert.equal(story.author, '')
  }
})

test('妹妹 evidence must survive the final cut; fallback can retain a supported note but never a mood', async t => {
  const detail = '妹妹接过杯盖，\n轻轻拧上。'
  const note = '妹妹还记得把盖子拧好。'
  let raw: object
  t.mock.method(globalThis, 'fetch', async () => modelResponse(JSON.stringify(raw)))
  for (const [text, modelExcerpt, evidence, kept, mood] of [
    [detail + '甲'.repeat(180), '', '妹妹接过杯盖。轻轻拧上', true, '暖'],
    ['甲'.repeat(150) + '。' + detail + '乙'.repeat(80), '', detail, false, undefined],
    [detail + '甲'.repeat(180), '抄错了', detail, true, undefined],
    ['甲'.repeat(180) + detail, '抄错了', detail, false, undefined],
    [detail + '甲'.repeat(180), '', '，！', false, undefined],
    [detail + '甲'.repeat(180), '', 42, false, undefined],
    [detail + '甲'.repeat(180), '', '妹妹轻轻拧上', false, undefined],
  ] as const) {
    raw = { ...valid, note, excerpt: modelExcerpt || text, noteEvidence: evidence, mood: '暖' }
    const r = await pick('杯子', [], [{ ...source, text }])
    assert.ok(r.story && text.includes(r.story.excerpt))
    assert.equal(r.note, kept ? note : '有人这样记得杯子。')
    assert.equal(r.mood, mood)
    assert.ok(!('noteEvidence' in r))
  }
  for (const fields of [{ mood: '别的' }, {}, { note: '你真好。', mood: '暖' }, { chosen: null, mood: '暖' }]) {
    raw = { ...valid, ...fields }
    assert.ok(!('mood' in await pick('杯子', [], [source])))
  }
})

test('eval-pick CLI separates an upstream ERROR from NONE and counts metrics per returned card', async t => {
  const logs: string[] = []
  t.mock.method(console, 'log', (s: string) => logs.push(s))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return modelResponse(JSON.stringify({ ...valid, mood: '暖' }))
    return new Response('', { status: 504 })
  })
  const previous = process.argv
  try {
    process.argv = ['node', 'eval-pick', '杯子,空样本,杯子', '1']
    await import('../scripts/eval-pick.ts')
  } finally { process.argv = previous }
  assert.match(logs.join('\n'), /OK 1\/3  WRONG 0\/3  NONE 1\/3 .*ERROR 1\/3/)
  assert.match(logs.join('\n'), /中性读后感 0\/1 .*excerptTruncated 0\/1 .*连续原文 1\/1 .*"暖":1/)
})

test('old answer and article fields accepted, full text screened before clipping, bad client input returns 400', async () => {
  const article = { ...source, contentType: 'Article', id: 'https://zhuanlan.zhihu.com/p/42', url: 'https://zhuanlan.zhihu.com/p/42?utm_source=demo' }
  const candidates = readCandidates([{ ...source, extra: 'ignored' }, article])
  assert.deepEqual(candidates, [source, article])
  assert.deepEqual(readCandidates([{ ...source, text: '甲'.repeat(3001) + '轻生' }]), [])
  assert.deepEqual(readCandidates([{ ...source, title: '征集小说' }]), [])
  for (const value of [null, {}, [null], [{ ...source, author: null }], [{ ...source, votes: '1' }],
    [{ ...source, url: source.id }], [{ ...source, id: sample(2).id }],
    ...['http://www.zhihu.com', 'https://www.zhihu.com.example', 'https://test@www.zhihu.com', 'https://www.zhihu.com:8443'].map(
      origin => [{ ...source, url: source.url.replace('https://www.zhihu.com', origin) }]),
    [{ ...article, url: 'https://zhuanlan.zhihu.com/redirect?utm_source=x' }],
  ]) {
    const res = await app.request('/api/pick', { method: 'POST', body: JSON.stringify({ label: '杯子', candidates: value }) })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).code, 'invalid_request')
  }
})
