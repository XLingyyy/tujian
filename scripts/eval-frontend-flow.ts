// The scan exactly as web/src/components/ScanFlow.tsx run() does it in tiered mode (2026-11-24):
// exact layer (at most two batches), then one step back if the search was complete. Real models + Zhihu.
// Usage: [FORCE_SIMILAR=1] npx tsx scripts/eval-frontend-flow.ts [repeats=1] <photo>...
//   FORCE_SIMILAR=1 skips the exact layer, to check the step back on its own.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { Candidate, PickResult, StoryMatch } from '../shared/types.ts'
import { findCandidates, identify, pick } from '../server/pipeline.ts'

const [n, ...photos] = process.argv.slice(2)
const repeats = Number(n) || 1
const dataUrl = (p: string) => `data:image/${p.endsWith('.png') ? 'png' : 'jpeg'};base64,` + readFileSync(p).toString('base64')
const time = () => ({ deadline: Date.now() + 25_000 })

for (const p of photos) {
  for (let i = 0; i < repeats; i++) {
    const t0 = Date.now()
    const id = await identify(dataUrl(p), undefined, undefined, '', undefined, 'tiered-v1')
    const plan = id.searchPlan
    if (id.kind !== 'object' || !plan) {
      console.log(`${basename(p)} #${i + 1}: ${id.kind} (no plan)`)
      continue
    }
    const exact: StoryMatch = { kind: 'exact', topic: id.label }
    const judge = (cs: Candidate[], m: StoryMatch) => pick(id.label, id.queryNames, cs, id.scene, id.media, '', undefined, m)
    const steps: string[] = []
    const force = process.env.FORCE_SIMILAR === '1'
    const first = force ? { candidates: [], attemptedNames: plan.exactNames, partial: false, hasUndelivered: false } : await findCandidates(plan.exactNames, [], time())
    let incomplete = first.partial
    let result: PickResult | null = first.candidates.length ? await judge(first.candidates, exact) : null
    steps.push(`exact1 n=${first.candidates.length}${result?.story ? ' ✓' : ''}`)
    const untried = plan.exactNames.filter((x) => !first.attemptedNames.includes(x))
    if (!result?.story && !incomplete && (first.hasUndelivered || untried.length)) {
      const more = await findCandidates(first.hasUndelivered ? [...first.attemptedNames, ...untried] : untried, first.candidates.map((c) => c.id), time())
      incomplete ||= more.partial
      if (more.candidates.length) result = await judge(more.candidates, exact)
      steps.push(`exact2 n=${more.candidates.length}${result?.story ? ' ✓' : ''}`)
    }
    if (!result?.story && !incomplete && plan.expansion && (!id.media || plan.expansion.kind === 'similar')) {
      const wider: StoryMatch = { kind: plan.expansion.kind, topic: plan.expansion.name }
      const more = await findCandidates([wider.topic], [], time())
      incomplete ||= more.partial
      const r = more.candidates.length ? await judge(more.candidates, wider) : null
      if (r?.story && r.match?.kind === wider.kind) result = r
      steps.push(`${wider.kind}(${wider.topic}) n=${more.candidates.length}${r?.story ? ' ✓' : ''}`)
    }
    const s = result?.story
    console.log(`${basename(p)} #${i + 1}: ${id.label} take=${JSON.stringify(id.take ?? null)} | ${steps.join(' → ')} | ${Date.now() - t0}ms`)
    if (s) console.log(`   [${result!.match?.kind}] ${s.author || '一位知乎用户'}《${s.title.slice(0, 30)}》 ${s.excerpt.slice(0, 50)}… | 看山: ${result!.note} | 问: ${result!.question}`)
  }
}
