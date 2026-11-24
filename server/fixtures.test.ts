import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { isolate } from './test-support.ts'

const dir = isolate()
const path = new URL('../data/fixtures.json', import.meta.url)
const { findCandidates } = await import('./pipeline.ts')
const { fixtureCandidates, fixtureObjects } = await import('./fixtures.ts')

// A digest of the ordered usable candidate IDs per object in the previous pipeline.
// The labelled corpus is local-only. Clean checkouts still run the synthetic search tests.
test('round-5 offline corpus preserves candidate membership and delivery order across pages', { skip: !existsSync(path) }, async () => {
  copyFileSync(path, join(dir, 'data/fixtures.json'))
  const groups = []
  let input = 0, delivered = 0, firstPages = 0
  for (const name of fixtureObjects()) {
    input += fixtureCandidates(name).length
    const ids: string[] = []
    for (;;) {
      const page = await findCandidates([name], ids)
      if (!ids.length) firstPages += page.candidates.length
      ids.push(...page.candidates.map(c => c.id))
      if (!page.hasUndelivered) break
      assert.equal(page.candidates.length, 16)
    }
    assert.equal(ids.length, new Set(ids).size)
    delivered += ids.length
    groups.push([name, ids])
  }
  assert.deepEqual([groups.length, input, delivered, firstPages], [27, 470, 463, 427])
  assert.equal(createHash('sha256').update(JSON.stringify(groups)).digest('hex'),
    'ddad5f156adfa58ede8be0ad96b7bd8b7d626700f56da884b9409dd8c9e89630')
})
