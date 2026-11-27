import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IdentifyResult, Media, SearchPlan, StoryMatch } from '../shared/types.ts'
import { isolate, modelResponse, sample } from './test-support.ts'

const dir = isolate({ LLM_API_KEY: 'fake', ZHIHU_ACCESS_SECRET: 'fake' })
const { app } = await import('./app.ts')
const { identifyMessages, pickMessages } = await import('./prompts.ts')
const { evaluateScan } = await import('../scripts/eval-scan.ts')
const image = 'data:image/png;base64,YQ=='
const mode = 'tiered-v1'
const post = async (path: string, body: unknown) => (await app.request('/api/' + path, {
  method: 'POST', body: JSON.stringify(body),
})).json()

test('negotiated identification keeps actual landmark, precise aliases, singer, privacy and unclear works', async t => {
  let raw: object = {}
  t.mock.method(globalThis, 'fetch', async () => modelResponse(JSON.stringify(raw)))
  const landmark = '澳门巴黎人酒店埃菲尔铁塔'
  const expansion = { kind: 'prototype', name: '埃菲尔铁塔', protoPlace: '巴黎' }
  raw = { kind: 'object', landmark, queryNames: ['澳门巴黎人铁塔', '埃菲尔铁塔'], expansion }
  const id = await post('identify', { image, matchMode: mode })
  assert.equal(id.label, landmark)
  assert.deepEqual(id.searchPlan, { exactNames: [landmark, '澳门巴黎人铁塔'], expansion })
  const old = await post('identify', { image })
  assert.equal(old.label, landmark.slice(0, 8))
  assert.ok(!('searchPlan' in old))
  raw = { kind: 'object', landmark, queryNames: [landmark], expansion: { kind: 'category', name: '铁塔' } }
  assert.deepEqual((await post('identify', { image, matchMode: mode })).searchPlan, { exactNames: [landmark] })
  raw = { kind: 'object', queryNames: ['生椰拿铁', '咖啡'], expansion: { kind: 'category', name: '咖啡', protoPlace: '巴黎' } }
  assert.deepEqual((await post('identify', { image, matchMode: mode })).searchPlan,
    { exactNames: ['生椰拿铁'], expansion: { kind: 'category', name: '咖啡' } })
  raw = { kind: 'object', media: 'song', title: '同名', artist: '甲', queryNames: ['歌曲'], expansion: { kind: 'category', name: '音乐' } }
  assert.deepEqual((await post('identify', { image, matchMode: mode })).searchPlan, { exactNames: ['甲的《同名》', '《同名》'] })
  for (const kind of ['sensitive', 'person', 'object']) {
    raw = { kind, media: 'game', title: '', queryNames: ['射击游戏'], expansion: { kind: 'category', name: '游戏' } }
    const blocked = await post('identify', { image, matchMode: mode })
    assert.equal(blocked.kind, kind === 'object' ? 'unclear' : kind)
    assert.deepEqual(blocked.queryNames, [])
    assert.ok(!blocked.searchPlan)
    assert.deepEqual((await evaluateScan(blocked)).batches, [])
  }
})

test('tiered identification stops a style-only tower before search and keeps named sites and ordinary objects', async t => {
  const clockTower = { kind: 'object', landmark: '', queryNames: ['钟楼', '仿威尼斯钟楼建筑'],
    scene: '带威尼斯风格钟楼的高层酒店建筑', remark: '飞狮雕塑立在石柱上，挺有特色的。' }
  let raw: object = clockTower
  let searches = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (new URL(url).searchParams.has('Query')) searches++
    return modelResponse(JSON.stringify(raw))
  })
  for (const description of [clockTower, { ...clockTower, queryNames: ['钟楼'] },
    { ...clockTower, scene: '' }, { ...clockTower, queryNames: ['铁塔'], scene: '钢架结构的铁塔仿建' }]) {
    raw = description
    const id = await post('identify', { image, matchMode: mode })
    assert.equal(id.kind, 'unclear')
    assert.deepEqual(id.queryNames, [])
    assert.ok(!('searchPlan' in id))
    assert.deepEqual((await evaluateScan(id)).batches, [])
  }
  assert.equal(searches, 0)
  raw = clockTower
  assert.equal((await post('identify', { image })).label, '钟楼')
  for (const [description, label] of [
    [{ ...clockTower, landmark: '澳门威尼斯人酒店', queryNames: ['澳门威尼斯人'] }, '澳门威尼斯人酒店'],
    [{ kind: 'object', queryNames: ['铁塔'], scene: '架着输电线的钢塔' }, '铁塔'],
    [{ ...clockTower, media: 'video', title: '钟楼' }, '钟楼'],
  ] as const) {
    raw = description
    const id = await post('identify', { image, matchMode: mode })
    assert.equal(id.kind, 'object')
    assert.equal(id.searchPlan.exactNames[0], label)
  }
})

test('HTTP pick validates layer, keeps match for a miss, and omits it for a legacy request', async () => {
  const body = { candidates: [], names: ['杯子'], label: '杯子' }
  for (const match of [null, [], { kind: 'new', topic: '杯子' }, { kind: 'exact', topic: ' ' },
    { kind: 'category', topic: '甲'.repeat(61) }, { kind: 'exact', topic: 4 }]) {
    assert.equal((await post('pick', { ...body, match })).code, 'invalid_request')
  }
  for (const media of ['song', 'game', 'video']) {
    assert.equal((await post('pick', { ...body, media, match: { kind: 'category', topic: '作品' } })).code, 'invalid_request')
  }
  const match = { kind: 'prototype', topic: '埃菲尔铁塔' }
  const missed = await post('pick', { ...body, match })
  assert.equal(missed.story, null)
  assert.deepEqual(missed.match, match)
  assert.ok(!('mood' in missed))
  assert.ok(!('match' in await post('pick', body)))
})

test('HTTP pick keeps prototype questions about the photographed site for both recognition labels', async t => {
  const candidate = sample()
  const topic = '埃菲尔铁塔'
  const match = { kind: 'prototype', topic }
  const fallback = '拍这张照片时，你是路过这里，还是专程来的？'
  let question = '', protoPlace: unknown = '巴黎'
  t.mock.method(globalThis, 'fetch', async () => modelResponse(JSON.stringify({
    chosen: 'c1', verdicts: [{ id: 'c1', type: 'E', usable: true }], excerpt: candidate.text, note: '', question, protoPlace,
  })))
  for (const label of ['澳门巴黎人酒店', '澳门巴黎人铁塔']) {
    const body = { label, names: [label], candidates: [candidate], match }
    const safe = ['你身后这座铁塔，是路过还是专程来的？', '你是在澳门巴黎人这边拍的吗？', `你是什么时候到${label}的？`]
    const unsafe = ['你是在巴黎哪里拍到这座铁塔的？', '你去巴黎时是几月？', '埃菲尔铁塔你去过几次？',
      `拍完${label}，你又去了巴黎吗？`, '从澳门巴黎人到埃菲尔铁塔要多久？']
    for (question of [...unsafe, ...safe]) {
      const card = await post('pick', body)
      assert.equal(card.story.url, candidate.url)
      assert.equal(card.question, safe.includes(question) ? question : fallback, label + ' / ' + question)
      assert.deepEqual(card.match, match)
      assert.ok(!('protoPlace' in card))
    }
    question = '你去巴黎时是几月？'
    for (const other of [undefined, { kind: 'exact', topic: label }, { kind: 'category', topic: '建筑' }]) {
      assert.equal((await post('pick', { ...body, match: other })).question, question)
    }
  }
  const body = { label: '仿建钟楼', names: ['仿建钟楼'], candidates: [candidate], match: { kind: 'prototype', topic: '大本钟' } }
  question = '你在伦敦待了几天？'
  for (protoPlace of ['伦敦', '', undefined, 7]) {
    assert.equal((await post('pick', body)).question, fallback)
  }
  protoPlace = '伦敦'
  question = '拍钟楼时你和谁在一起？'
  assert.equal((await post('pick', body)).question, question)
})

test('tiered HTTP scan can pick another prototype story and retains the photographed location on the card', async t => {
  const label = '澳门巴黎人塔楼', topic = '巴黎埃菲尔铁塔'
  const match = { kind: 'prototype', topic }
  const rows = [sample(96), sample(97)]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const q = new URL(url).searchParams.get('Query')
    if (q) return Response.json({ Code: 0, Data: { Items: q.includes(topic) ? rows.map((row, i) => ({
      Url: row.url, AuthorName: '样本' + i, ContentText: row.text, ContentType: 'Answer',
    })) : [] } })
    const [system, user] = JSON.parse(String(init.body)).messages
    if (Array.isArray(user.content)) return modelResponse(JSON.stringify({
      kind: 'object', landmark: label, expansion: { kind: 'prototype', name: topic },
    }))
    assert.ok(system.content.includes('原型地标「' + topic + '」') && system.content.includes('「' + label + '」当地的这座建筑'))
    return modelResponse(JSON.stringify({ chosen: 'c1', verdicts: [{ id: 'c1', type: 'E', usable: true }],
      excerpt: rows[0].text, note: '休息时喝了一口水。', question: '和谁一起过来的？', mood: '平常', protoPlace: '巴黎' }))
  })
  const id = await post('identify', { image, matchMode: mode })
  const exact = await post('candidates', { names: id.searchPlan.exactNames, matchMode: mode })
  assert.deepEqual(exact.candidates, [])
  const broad = await post('candidates', { names: [id.searchPlan.expansion.name], matchMode: mode })
  assert.deepEqual(broad.searchMeta.attemptedNames, [topic])
  const saved = []
  for (const candidate of broad.candidates) {
    const r = await post('pick', { label: id.label, names: id.queryNames, scene: id.scene, candidates: [candidate], match })
    assert.deepEqual(r.match, match)
    assert.equal(r.story.url, candidate.url)
    saved.push({ label: id.label, match: r.match, story: r.story })
  }
  assert.deepEqual(saved.map(c => c.story.author), ['样本0', '样本1'])
  for (const card of JSON.parse(JSON.stringify(saved))) {
    assert.equal(card.label, label)
    assert.deepEqual(card.match, match)
  }
})

test('eval-live CLI writes a labelled expansion and per-card metrics with a synthetic upstream', async t => {
  const logs: string[] = []
  t.mock.method(console, 'log', (s: string) => logs.push(s))
  const sampleStory = sample()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const q = new URL(url).searchParams.get('Query')
    if (q) return Response.json({ Code: 0, Data: { Items: q.includes('花茶') ? [{
      Url: sampleStory.url, ContentText: sampleStory.text,
    }] : [] } })
    const messages = JSON.parse(String(init.body)).messages
    if (Array.isArray(messages[1].content)) return modelResponse(JSON.stringify({
      kind: 'object', queryNames: ['桂花燕麦茶'], expansion: { kind: 'category', name: '花茶' },
    }))
    return modelResponse(JSON.stringify({ chosen: 'c1', verdicts: [{ id: 'c1', type: 'E', usable: true }],
      excerpt: sampleStory.text, note: '杯盖还在。', question: '常喝吗？', mood: '平常' }))
  })
  const photos = join(dir, 'photos'), out = join(dir, 'results.json')
  mkdirSync(photos)
  writeFileSync(join(photos, '1.jpg'), 'synthetic image bytes')
  const previous = process.argv
  try {
    process.argv = ['node', 'eval-live', photos, out, '--tiered']
    await import('../scripts/eval-live.ts')
  } finally { process.argv = previous }
  const [row] = JSON.parse(readFileSync(out, 'utf8'))
  assert.deepEqual(row.match, { kind: 'category', topic: '花茶' })
  assert.deepEqual([row.queries, row.label, row.neutral, row.mood, row.excerptTruncated, row.continuous],
    [4, '桂花燕麦茶', false, '平常', false, true])
  assert.ok(logs.some(s => s.includes('中性读后感 0/1') && s.includes('连续原文 1/1')))
})

test('prompt keeps privacy, main-photo granularity, fiction and travel counterexamples, and singer identity', () => {
  const single = identifyMessages(image)[0].content as string
  assert.ok(!single.includes('补图只帮'))
  const multi = identifyMessages([image, image], '', mode)[0].content as string
  assert.match(multi, /仍叫马克杯/)
  assert.match(multi, /任何一张里有证件/)
  assert.match(multi, /"protoPlace":"巴黎"/)
  assert.doesNotMatch(single, /protoPlace/)
  const prompt = (media: Media, match?: StoryMatch) =>
    pickMessages('照片主体', [], '', media, '歌手甲', '', match)[0].content
  const exact = prompt('song', { kind: 'exact', topic: '歌名' })
  assert.match(exact, /歌手甲唱的/)
  assert.match(exact, /别的歌手的同名歌不算/)
  assert.match(exact, /真名或一两句对白本身不构成虚构/)
  assert.match(exact, /只列到达时间、路线、拍照点或票价/)
  assert.doesNotMatch(exact, /同一个系列也算|大类相同就算|或它的原型/)
  assert.match(prompt('game'), /同一个系列也算/)
  const proto = prompt('', { kind: 'prototype', topic: '埃菲尔铁塔' })
  assert.match(proto, /本批只核对原型地标「埃菲尔铁塔」/)
  assert.match(proto, /提问只问照片主体/)
  assert.match(proto, /用户不一定去过那里/)
  assert.match(proto, /"protoPlace":""/)
  assert.doesNotMatch(exact, /protoPlace/)
})

test('exact media keeps first-person listening, playing and viewing, and requires the same work', () => {
  for (const [media, title, verb] of [
    ['song', '没有人心疼我', '听'], ['game', '我的世界', '玩'], ['video', '千与千寻', '看'],
  ] as const) {
    const system = pickMessages(title, [], '', media, '陈雪凝', '', { kind: 'exact', topic: title })[0].content
    assert.ok(system.includes(`作者自己${verb}${title}的经历，或者${title}在作者生活里出现的一段事`))
    assert.ok(system.includes('必须是这一部，别的作品都不算'))
    assert.ok(system.includes('只在一串名字里提到它也不算'))
    assert.ok(!system.includes('同一个系列也算'))
    if (media === 'song') assert.match(system, /陈雪凝唱的；明确写的是别的歌手的同名歌不算/)
  }
})

const photo = (label: string, expansion?: SearchPlan['expansion']): IdentifyResult => ({
  kind: 'object', media: '', label, scene: '', memo: '', remark: '', queryNames: [label], searchPlan: { exactNames: [label], expansion },
})

test('precise aliases and surplus use at most two exact batches; then one step back even with exact surplus (2026-11-25)', async t => {
  let queryCalls = 0
  const judged: string[][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const q = new URL(url).searchParams.get('Query')
    if (q) {
      queryCalls++
      const offset = (q.includes('别名') ? 100 : 0) + (q.startsWith('关于') ? 0 : 10)
      return Response.json({ Code: 0, Data: { Items: Array.from({ length: 10 }, (_, i) => ({
        Url: sample(offset + i).url, Title: '标题' + (offset + i), ContentText: sample().text,
      })) } })
    }
    const body = JSON.parse(String(init.body)).messages[1].content as string
    const ids = Array.from(body.matchAll(/\[(c\d+)\]/g), m => m[1])
    judged.push(Array.from(body.matchAll(/标题(\d+)/g), m => m[1]))
    return modelResponse(JSON.stringify({ chosen: null, verdicts: ids.map(id => ({ id, type: 'O', usable: false })) }))
  })
  const id = photo('有余量', { kind: 'category', name: '上位词' })
  id.searchPlan!.exactNames.push('同物别名')
  const scan = await evaluateScan(id)
  assert.deepEqual(scan.batches.map(b => b.names), [['有余量'], ['有余量', '同物别名'], ['上位词']])
  assert.deepEqual(scan.batches.map(b => b.match?.kind), ['exact', 'exact', 'category'])
  assert.deepEqual(scan.batches.slice(0, 2).map(b => b.count), [16, 16])
  assert.equal(scan.stop, 'batch-limit')
  assert.equal(queryCalls, 6)
  assert.equal(new Set(judged.slice(0, 2).flat()).size, 32)
})

test('exact first, one separate expansion, same URL may qualify at the new layer, partial misses are searched again', async t => {
  const origin = sample(12)
  let selected = false, partial = false
  const queries: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const q = new URL(url).searchParams.get('Query')
    if (q) {
      queries.push(q)
      if (partial && q.startsWith('关于')) return Response.json({})
      return Response.json({ Code: 0, Data: { Items: [{ Url: origin.url, ContentText: origin.text }] } })
    }
    const system = JSON.parse(String(init.body)).messages[0].content as string
    const hit = selected || system.includes('本批只核对')
    return modelResponse(JSON.stringify({ chosen: hit ? 'c1' : null, verdicts: [{ id: 'c1', type: hit ? 'E' : 'O', usable: hit }],
      excerpt: origin.text, note: '杯盖还在。', question: '和谁来的？', mood: '暖' }))
  })
  for (const [label, kind, name] of [['澳门巴黎人铁塔', 'prototype', '埃菲尔铁塔'], ['生椰拿铁', 'category', '咖啡']] as const) {
    queries.length = 0
    const r = await evaluateScan(photo(label, { kind, name }))
    assert.deepEqual(r.batches.map(b => b.names), [[label], [name]])
    assert.deepEqual(queries, [`关于${label} 你有什么难忘的事`, `${label} 经历 记忆`, `关于${name} 你有什么难忘的事`, `${name} 经历 记忆`])
    assert.deepEqual(r.result?.match, { kind, topic: name })
    assert.equal(r.result?.story?.url, origin.url)
    assert.ok(r.continuous)
  }
  selected = true
  const local = await evaluateScan(photo('澳门巴黎人铁塔', { kind: 'prototype', name: '埃菲尔铁塔' }))
  assert.equal(local.batches.length, 1)
  assert.deepEqual(local.result?.match, { kind: 'exact', topic: '澳门巴黎人铁塔' })
  selected = false
  const noExpansion = await evaluateScan(photo('冷门游戏'))
  assert.equal(noExpansion.batches.length, 1)
  assert.equal(noExpansion.result?.story, null)
  assert.equal(noExpansion.stop, 'complete')
  const collected = await evaluateScan(photo('收藏过的杯子', { kind: 'category', name: '杯具' }), [origin.url.split('?')[0]])
  assert.deepEqual(collected.batches.map(b => b.count), [0, 0])
  assert.equal(collected.stop, 'complete')
  partial = true
  const incomplete = await evaluateScan(photo('部分成功', { kind: 'category', name: '咖啡' }))
  // the failed query is tried again within the exact budget (the retry finds only judged candidates: an empty partial
  // batch, not an error), then one step back, where the same story qualifies for 咖啡 (2026-11-25)
  assert.deepEqual(incomplete.batches.map(b => [b.match?.kind, b.partial, b.count]), [['exact', true, 1], ['exact', true, 0], ['category', false, 1]]) // 关于咖啡 is cached from the cases above
  assert.deepEqual(incomplete.result?.match, { kind: 'category', topic: '咖啡' })
  assert.equal(incomplete.stop, 'complete')
  selected = true
  const partialHit = await evaluateScan(photo('部分成功也出卡'))
  assert.equal(partialHit.result?.story?.url, origin.url)
  assert.equal(partialHit.batches[0].partial, true)
})
