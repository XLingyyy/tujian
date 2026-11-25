import assert from 'node:assert/strict'
import test from 'node:test'
import { isolate, modelResponse } from './test-support.ts'

isolate({ LLM_API_KEY: 'fake' })
const { app } = await import('./app.ts')
const post = (fields: object) => app.request('/api/reply', {
  method: 'POST', body: JSON.stringify({ label: '照片主体', excerpt: '合成引文', question: '多久了？', answer: '五年', ...fields }),
})
const valid = { reply: '  已经五年了。  ', ask: '', memoryNote: '' }

test('reply route distinguishes photo, story and relationship, including legacy cards', async t => {
  const prompts: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    prompts.push(JSON.parse(String(init.body)).messages[0].content)
    return modelResponse(JSON.stringify(valid))
  })
  for (const [fields, topic, relation] of [
    [{}, '照片主体', '主体相同'],
    [{ match: { kind: 'exact', topic: '照片主体' } }, '照片主体', '主体相同'],
    [{ match: { kind: 'category', topic: '咖啡' } }, '咖啡', '所属的大类'],
    [{ match: { kind: 'prototype', topic: '铁塔' } }, '铁塔', '的原型'],
    [{ media: 'song', match: { kind: 'similar', topic: '甲的《乙》' } }, '甲的《乙》', '相似的另一首歌'],
    [{ match: { kind: 'similar', topic: '甲的《乙》' } }, '甲的《乙》', '相似的另一首歌'],
  ] as const) {
    const calls = prompts.length
    assert.equal((await post(fields)).status, 200)
    assert.equal(prompts.length, calls + 1)
    const prompt = prompts.at(-1)!
    assert.ok(prompt.includes('用户拍的是「照片主体」'))
    assert.ok(prompt.includes(`引用的经历讲的是「${topic}」`))
    assert.ok(prompt.includes(relation))
    assert.ok(prompt.includes('只根据用户自己说过的话'))
  }
  for (const fields of [
    { media: 'game', match: { kind: 'similar', topic: '甲的《乙》' } },
    { media: 'song', match: { kind: 'category', topic: '音乐' } },
    { media: 'video', match: { kind: 'prototype', topic: '电影' } },
    { match: { kind: 'similar', topic: '同一首' } },
    { match: { kind: 'similar', topic: '甲的《照片主体》' } },
    { media: 'typo' },
  ]) assert.equal((await post(fields)).status, 400)
  assert.equal(prompts.length, 6)
})

test('reply schema shares the one retry allowance and never delivers an empty success', async t => {
  let outputs: unknown[] = [{}, valid]
  t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(outputs.length)
    return modelResponse(JSON.stringify(outputs.shift()))
  })
  const recovered = await post({})
  assert.deepEqual(await recovered.json(), { ok: true, ...valid, reply: valid.reply.trim() })
  assert.equal(outputs.length, 0)
  for (const bad of [{}, { ...valid, reply: '  ' }, { ...valid, reply: 42 }, { ...valid, ask: true }, { ...valid, memoryNote: {} }]) {
    outputs = [bad, bad]
    const r = await post({})
    assert.equal(r.status, 502)
    const body = await r.json()
    assert.equal(body.code, 'upstream_invalid')
    assert.equal(body.ok, false)
    assert.ok(!('reply' in body))
    assert.equal(outputs.length, 0)
  }
})
