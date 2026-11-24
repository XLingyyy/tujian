// Exercise the same per-layer request sequence a tiered-v1 client can issue.
import type { IdentifyResult, PickResult, StoryMatch } from '../shared/types.ts'
import { findCandidates, pick } from '../server/pipeline.ts'

export async function evaluateScan(id: IdentifyResult) {
  const seen = new Set<string>()
  const batches: { names: string[]; match?: StoryMatch; queries: string[]; count: number; partial: boolean; hasUndelivered: boolean }[] = []
  let result: PickResult | undefined
  let searchMs = 0, pickMs = 0
  let continuous = false
  async function batch(names: string[], match?: StoryMatch) {
    const t = Date.now()
    const found = await findCandidates(names, [...seen], undefined, match ? 'tiered-v1' : undefined)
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

  let stop: 'complete' | 'partial' | 'batch-limit' = 'complete'
  const plan = id.searchPlan
  if (id.kind === 'object' && plan) {
    let pending = plan.exactNames
    const attempted = new Set<string>()
    for (let i = 0; i < 2 && pending.length; i++) {
      const found = await batch(pending, { kind: 'exact', topic: id.label })
      for (const name of found.attemptedNames) attempted.add(name)
      if (result?.story) break
      if (found.partial) { stop = 'partial'; break }
      const untried = plan.exactNames.filter(n => !attempted.has(n))
      pending = found.hasUndelivered ? [...found.attemptedNames, ...untried] : untried
    }
    if (!result?.story && stop === 'complete') {
      if (pending.length) stop = 'batch-limit'
      else if (plan.expansion && (plan.expansion.kind === 'similar' ? id.media === 'song' : !id.media)) {
        // A Paris story rejected for Macau can be valid when judged against the prototype.
        seen.clear()
        const { kind, name } = plan.expansion
        const found = await batch([name], { kind, topic: name })
        if (!result?.story && found.partial) stop = 'partial'
        else if (!result?.story && found.hasUndelivered) stop = 'batch-limit'
      }
    }
  } else if (id.kind === 'object') {
    await batch(id.queryNames)
    if (!result?.story && id.queryNames.length > 1) await batch(id.queryNames.slice(1))
  }
  return { result, batches, stop, continuous, searchMs, pickMs }
}
