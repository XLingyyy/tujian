// Exercise the same per-layer request sequence a tiered-v1 client can issue.
import type { IdentifyResult, PickResult, StoryMatch } from '../shared/types.ts'
import { AUTO_BATCHES, continueNames } from '../shared/search.ts'
import { findCandidates, pick } from '../server/pipeline.ts'

export async function evaluateScan(id: IdentifyResult, collected: string[] = []) {
  const seen = new Set<string>()
  const batches: { names: string[]; match?: StoryMatch; queries: string[]; count: number; partial: boolean; hasUndelivered: boolean }[] = []
  let result: PickResult | undefined
  let searchMs = 0, pickMs = 0
  let continuous = false
  async function batch(names: string[], match?: StoryMatch) {
    const t = Date.now()
    const found = await findCandidates(names, [...collected, ...seen], undefined, match ? 'tiered-v1' : undefined)
    searchMs += Date.now() - t
    for (const c of found.candidates) seen.add(c.id)
    batches.push({ names: found.attemptedNames, match, queries: found.queries, count: found.candidates.length,
      partial: found.partial, hasUndelivered: found.hasUndelivered })
    if (found.candidates.length || !match) {
      const start = Date.now()
      const picked = await pick(id.label, id.queryNames, found.candidates, id.scene, id.media, '', undefined, match)
      pickMs += Date.now() - start
      result = picked
      const story = picked.story
      if (story) continuous = !!found.candidates.find(c => c.url === story.url)?.text.includes(story.excerpt)
    } else result = undefined
    return found
  }

  // Same rules as the page (web/src/components/ScanFlow.tsx `hunt`, 2026-11-25): a partly failed batch is searched
  // again within the budget (its names come back in continueNames); the exact layer gets AUTO_BATCHES.exact, then the
  // search steps back even if the exact layer has more (the card says it stepped back). 'batch-limit' = some layer
  // still had more when the automatic budget ran out (the page offers 「继续找找」).
  type Stop = 'complete' | 'batch-limit'
  let stop: Stop = 'complete'
  async function layer(names: string[], match: StoryMatch, limit: number): Promise<Stop> {
    for (let i = 0; i < limit && names.length; i++) {
      const found = await batch(names, match)
      if (result?.story) return 'complete'
      names = continueNames(found, names)
    }
    return names.length ? 'batch-limit' : 'complete'
  }
  const plan = id.searchPlan
  if (id.kind === 'object' && plan) {
    stop = await layer(plan.exactNames, { kind: 'exact', topic: id.label }, AUTO_BATCHES.exact)
    const wider = plan.expansion
    if (!result?.story && wider && (wider.kind === 'similar' ? id.media === 'song' : !id.media)) {
      // Rejudge exact-layer misses against the new topic. Collected stories stay excluded.
      seen.clear()
      const widerStop = await layer([wider.name], { kind: wider.kind, topic: wider.name }, AUTO_BATCHES.wider)
      if (!result?.story && widerStop === 'batch-limit') stop = 'batch-limit'
      if (result?.story) stop = 'complete'
    }
  } else if (id.kind === 'object') {
    await batch(id.queryNames)
    if (!result?.story && id.queryNames.length > 1) await batch(id.queryNames.slice(1))
  }
  return { result, batches, stop, continuous, searchMs, pickMs }
}
