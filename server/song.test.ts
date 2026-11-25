import assert from 'node:assert/strict'
import test from 'node:test'
import { isolate, modelResponse, sample } from './test-support.ts'

isolate({ LLM_API_KEY: 'fake', ZHIHU_ACCESS_SECRET: 'fake' })
const { app } = await import('./app.ts')
const { evaluateScan } = await import('../scripts/eval-scan.ts')
const post = (path: string, body: object) => app.request('/api/' + path, { method: 'POST', body: JSON.stringify(body) })
const mode = 'tiered-v1'
const image = 'data:image/png;base64,YQ=='
const title = '没有人心疼我'
const original = `陈雪凝的《${title}》`
const expansion = { kind: 'similar' as const, name: '另一位歌手的《深夜的车站》' }
const match = { kind: 'similar' as const, topic: expansion.name }
const take = '这几个字像一句忍了半天才说出来的话。'
const song = { kind: 'object', media: 'song', title, artist: '陈雪凝', take, expansion }

test('wider song stops with bare title pending; verbatim continuation searches that title only', async t => {
  const queries: string[] = []
  const qualified = '乙的《候车室》', bare = '《候车室》'
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const q = new URL(url).searchParams.get('Query')!
    queries.push(q)
    const count = q.includes(qualified) ? 8 : q.includes(bare) ? 1 : 0
    return Response.json({ Code: 0, Data: { Items: Array.from({ length: count }, (_, i) => ({
      Url: sample(i + (count === 8 ? 0 : 100)).url, ContentText: sample().text,
    })) } })
  })
  const scan = await evaluateScan({ kind: 'object', label: '原歌', media: 'song', scene: '', remark: '', memo: '',
    queryNames: ['《原歌》'], searchPlan: { exactNames: ['《原歌》'], expansion: { kind: 'similar', name: qualified } } })
  assert.equal(scan.stop, 'batch-limit')
  assert.deepEqual(scan.batches.map(b => b.names), [['《原歌》'], [qualified]])
  const first = await (await post('candidates', { names: [qualified], matchMode: mode })).json()
  assert.deepEqual(first.searchMeta.continueNames, [bare])
  const second = await (await post('candidates', { names: first.searchMeta.continueNames, matchMode: mode,
    exclude: first.candidates.map((c: { id: string }) => c.id) })).json()
  assert.deepEqual(second.searchMeta.attemptedNames, [bare])
  assert.deepEqual(second.searchMeta.continueNames, [])
  assert.equal(second.candidates.length, 1)
  assert.equal(queries.length, 6)
})

test('one tiered identify returns the original take and an independent, qualified similar song', async t => {
  let raw: object = song, calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return modelResponse(JSON.stringify(raw)) })
  const identify = async (tiered = true) => (await post('identify', { image, ...(tiered && { matchMode: mode }) })).json()
  const id = await identify()
  assert.equal(calls, 1)
  assert.deepEqual(id.searchPlan, { exactNames: [original, `《${title}》`], expansion })
  assert.equal(id.take, take)
  assert.equal(id.label, title)
  const legacy = await identify(false)
  assert.ok(!('take' in legacy) && !('searchPlan' in legacy))

  for (const media of ['game', 'video', '']) {
    raw = { ...song, media, queryNames: ['马克杯'] }
    const other = await identify()
    assert.equal(other.kind, 'object')
    assert.ok(!other.take && !other.searchPlan.expansion)
  }
  raw = { ...song, take: '', expansion: null }
  const unsure = await identify()
  assert.ok(!('take' in unsure) && !('expansion' in unsure.searchPlan))
  raw = { ...song, title: '' }
  const unclear = await identify()
  assert.equal(unclear.kind, 'unclear')
  assert.ok(!unclear.take && !unclear.searchPlan)

  for (const bad of ['我以前听过这首歌。', '这是她二〇一九年发行的首张专辑。', '这首歌拿过金曲奖。', '听'.repeat(41), {}]) {
    raw = { ...song, take: bad }
    const r = await identify()
    assert.ok(!('take' in r))
    assert.deepEqual(r.searchPlan.expansion, expansion)
  }
  for (const name of [original, `翻唱者的《${title}》`, `陈雪凝的《${title}（Live）》`, '《没有歌手》', '乙的《 》']) {
    raw = { ...song, expansion: { kind: 'similar', name } }
    const r = await identify()
    assert.equal(r.take, take)
    assert.ok(!('expansion' in r.searchPlan))
  }
})

test('tiered identify drops a title or lyric echo while keeping an original take and the similar song', async t => {
  const echo = '当我哭的时候，有没有人会心疼呢。'
  const impression = '像在门口站了很久，伸出手又没敲门。'
  let raw: object
  t.mock.method(globalThis, 'fetch', async () => modelResponse(JSON.stringify(raw)))
  const cases: [Record<string, unknown>, boolean][] = [
    [{ take: echo, scene: '屏幕滚动到“当我哭的时候”这一句。' }, false],
    [{ take: echo, remark: '「当我哭的时候」，这句停在屏幕上。' }, false],
    [{ take: echo, scene: '播放器显示歌词：当我哭的时候，下面是暂停键。' }, false],
    [{ take: echo, takeLyric: '当我哭的时候' }, false],
    [{ take: '当我哭的，时 候，好像没人听见。', takeLyric: '到了夜里，当我哭的时候，窗外很安静' }, false],
    [{ take: '没，有人 心疼我，真委屈。' }, false],
    [{ title: '青、绿', take: '青绿两个字很安静。' }, false],
    [{ take: impression, takeLyric: '当我哭的时候', scene: '画面写着“当我哭的时候”。' }, true],
    [{ take: '像在门口站了一整夜。', remark: '“在门口站了”' }, true], // five characters
    [{ take: impression, scene: '「像在门」与「口站了」分两行显示。' }, true],
    [{ take: impression, takeLyric: null, scene: 3 }, true],
  ]
  for (const [fields, keep] of cases) {
    raw = { ...song, ...fields }
    const id = await (await post('identify', { image, matchMode: mode })).json()
    assert.equal('take' in id, keep, JSON.stringify(fields))
    if (keep) assert.equal(id.take, fields.take)
    assert.ok(!('takeLyric' in id))
    assert.deepEqual(id.searchPlan.expansion, expansion)
  }
})

test('similar is song-only and requires a different song with a complete artist and title', async () => {
  const body = { label: title, names: [original], candidates: [], media: 'song', match }
  for (const invalid of [
    { media: 'game' }, { media: 'video' }, { media: '' }, { match: { ...match, kind: 'similarr' } },
    { match: { ...match, kind: ['similar'] } }, { match: { ...match, kind: 'prototype' } },
    ...[original, '《歌名》', '甲的《乙》尾巴', '甲'.repeat(21) + '的《乙》', '甲的《' + '乙'.repeat(61) + '》']
      .map(topic => ({ match: { ...match, topic } })),
  ]) {
    const res = await post('pick', { ...body, ...invalid })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).code, 'invalid_request')
  }
  const longMatch = { ...match, topic: '甲'.repeat(20) + '的《' + '乙'.repeat(60) + '》' }
  const miss = await (await post('pick', { ...body, match: longMatch })).json()
  assert.equal(miss.story, null)
  assert.deepEqual(miss.match, longMatch)
})

test('HTTP similar lookup uses qualified and bare names, judges only the suggested song, asks about the original', async t => {
  const queries: string[] = []
  const text = '我第一次听另一位歌手唱《深夜的车站》，是在末班车上。'.repeat(3)
  const target = { ...sample(202), text }
  const unrelated = { ...sample(201), text: `那天我听了《${title}》。`.repeat(7) }
  let question = '你常在哪听《深夜的车站》？', modelCalls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const q = new URL(url).searchParams.get('Query')
    if (q) {
      queries.push(q)
      const row = q.includes('的《') ? unrelated : target
      return Response.json({ Code: 0, Data: { Items: [{ Url: row.url, ContentText: row.text, ContentType: 'Answer' }] } })
    }
    modelCalls++
    const [system, user] = JSON.parse(String(init.body)).messages
    assert.ok(system.content.includes('作者自己听深夜的车站的经历'))
    assert.ok(system.content.includes('这首歌是另一位歌手唱的；'))
    assert.ok(system.content.includes('明确写的是别的歌手的同名歌不算'))
    assert.ok(system.content.includes(`question 里写明《${title}》`))
    assert.ok(!system.content.includes('同一个系列也算'))
    assert.ok(user.content.includes(target.text) && !user.content.includes(unrelated.text))
    return modelResponse(JSON.stringify({ chosen: 'c1', verdicts: [{ id: 'c1', type: 'E', usable: true }],
      excerpt: text, note: '这一路坐到了末班。', question }))
  })
  const legacy = await (await post('candidates', { names: [expansion.name] })).json()
  assert.deepEqual(legacy.searchMeta.attemptedNames, [expansion.name])
  const result = await (await post('candidates', { names: [expansion.name], matchMode: mode })).json()
  assert.deepEqual(result.searchMeta.attemptedNames, [expansion.name, '《深夜的车站》'])
  assert.deepEqual(queries, [expansion.name, '《深夜的车站》'].flatMap(n => [`关于${n} 你有什么难忘的事`, `${n} 经历 记忆`]))
  const body = { label: title, names: [original], media: 'song', match, candidates: result.candidates }
  const picked = await (await post('pick', body)).json()
  assert.equal(picked.checked, 1)
  assert.deepEqual(picked.match, match)
  assert.equal(picked.story.url, target.url)
  assert.ok(target.text.includes(picked.story.excerpt))
  assert.ok(picked.question.includes(title) && !picked.question.includes('深夜的车站'))
  question = `你从哪儿听到《${title}》的？`
  assert.equal((await (await post('pick', body)).json()).question, question)
  const empty = await (await post('pick', { ...body, candidates: [unrelated] })).json()
  assert.equal(empty.checked, 0)
  assert.equal(empty.story, null)
  assert.equal(modelCalls, 2)
})

test('evaluation searches similar after an exact miss, stops on an exact hit, and searches a partial miss again', async t => {
  const text = (n: string) => `我第一次听《${n}》的时候，刚和朋友一起走到学校门口。`.repeat(3)
  const suggested = '路口的灯'
  const alternative = { kind: 'similar' as const, name: `乙的《${suggested}》` }
  let hit = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const q = new URL(url).searchParams.get('Query')
    if (q) {
      if (q.includes('未查完') && q.startsWith('关于')) return Response.json({})
      const name = q.includes(suggested) ? suggested : q.includes('未查完') ? '无关歌曲' : hit ? '重逢' : ''
      return Response.json({ Code: 0, Data: { Items: name ? [{ Url: sample(203).url, ContentText: text(name) }] : [] } })
    }
    const system = JSON.parse(String(init.body)).messages[0].content as string
    const name = system.includes('作者自己听重逢') ? '重逢' : suggested
    return modelResponse(JSON.stringify({ chosen: 'c1', verdicts: [{ id: 'c1', type: 'E', usable: true }],
      excerpt: text(name), note: '两个人刚到校门口。', question: '' }))
  })
  for (const name of [title, '重逢', '未查完']) {
    hit = name === '重逢'
    const names = [`甲的《${name}》`, `《${name}》`]
    const r = await evaluateScan({ kind: 'object', label: name, media: 'song', scene: '', remark: '', memo: '',
      queryNames: names, searchPlan: { exactNames: names, expansion: alternative } })
    if (name === '未查完') {
      // a partly failed exact batch is searched again within the budget, then the search steps back (2026-11-25)
      assert.deepEqual(r.batches.map(b => [b.match?.kind, b.partial]), [['exact', true], ['exact', true], ['similar', false]])
      assert.equal(r.result?.match?.kind, 'similar')
    } else {
      assert.deepEqual(r.batches.map(b => b.match?.kind), name === title ? ['exact', 'similar'] : ['exact'])
      assert.equal(r.result?.match?.kind, hit ? 'exact' : 'similar')
      assert.ok(r.continuous)
    }
  }
})
