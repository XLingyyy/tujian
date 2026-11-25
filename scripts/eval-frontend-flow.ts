// The scan exactly as web/src/components/ScanFlow.tsx run() does it in tiered mode (2026-11-24):
// exact layer (at most two batches), then one step back if the search was complete. Real models + Zhihu.
// Usage: [FORCE_SIMILAR=1] npx tsx scripts/eval-frontend-flow.ts [repeats=1] <photo>...
//   FORCE_SIMILAR=1 skips the exact layer, to check the step back on its own.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { identify } from '../server/pipeline.ts'
import { evaluateScan } from './eval-scan.ts'

const [n, ...photos] = process.argv.slice(2)
const repeats = Number(n) || 1
const dataUrl = (p: string) => `data:image/${p.endsWith('.png') ? 'png' : 'jpeg'};base64,` + readFileSync(p).toString('base64')

for (const p of photos) {
  for (let i = 0; i < repeats; i++) {
    const t0 = Date.now()
    const id = await identify(dataUrl(p), undefined, undefined, '', undefined, 'tiered-v1')
    const plan = id.searchPlan
    if (id.kind !== 'object' || !plan) {
      console.log(`${basename(p)} #${i + 1}: ${id.kind} (no plan)`)
      continue
    }
    const force = process.env.FORCE_SIMILAR === '1'
    const scan = await evaluateScan(force ? { ...id, searchPlan: { ...plan, exactNames: [] } } : id)
    const { result } = scan
    const steps = scan.batches.map(b => `${b.match?.kind}(${b.names.join('/')}) n=${b.count}`)
    steps.push(scan.stop)
    const s = result?.story
    console.log(`${basename(p)} #${i + 1}: ${id.label} take=${JSON.stringify(id.take ?? null)} | ${steps.join(' → ')} | ${Date.now() - t0}ms`)
    if (s) console.log(`   [${result!.match?.kind}] ${s.author || '一位知乎用户'}《${s.title.slice(0, 30)}》 ${s.excerpt.slice(0, 50)}… | 看山: ${result!.note} | 问: ${result!.question}`)
  }
}
