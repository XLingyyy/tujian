// Repeat tiered vs legacy on the cases where they disagreed (2026-11-24, polish round 1).
// Usage: npx tsx scripts/eval-tiered-cases.ts [repeats=3] <photo>...
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { identify } from '../server/pipeline.ts'
import { evaluateScan } from './eval-scan.ts'

const [n, ...photos] = process.argv.slice(2)
const repeats = Number(n) || 3
const dataUrl = (p: string) => `data:image/${p.endsWith('.png') ? 'png' : 'jpeg'};base64,` + readFileSync(p).toString('base64')

for (const p of photos) {
  for (const mode of ['legacy', 'tiered'] as const) {
    for (let i = 0; i < repeats; i++) {
      const run = `${basename(p)} ${mode} #${i + 1}`
      try {
        const id = await identify(dataUrl(p), undefined, undefined, '', undefined, mode === 'tiered' ? 'tiered-v1' : undefined)
        console.log(`${run}: take=${JSON.stringify(id.take ?? null)} expansion=${JSON.stringify(id.searchPlan?.expansion ?? null)}`)
        const s = await evaluateScan(id)
        const st = s.result?.story
        console.log(
          `${run}: ${id.kind} label=${id.label} plan=${JSON.stringify(id.searchPlan ?? id.queryNames)} → ${st ? `CARD [${s.result?.match?.kind ?? '-'}:${s.result?.match?.topic ?? ''}] 《${st.title.slice(0, 30)}》 ${st.excerpt.slice(0, 30)}` : `none (${s.stop})`}`,
        )
      } catch (e) {
        console.log(`${run}: ERROR ${(e as Error).message}`)
      }
    }
  }
}
