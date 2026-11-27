// Run the real chain (identify -> Zhihu search -> pick) on a folder of photos, serially.
// Photos should already be resized like the web app does (<=768px JPEG since 2026-11-27).
// Usage: npx tsx scripts/eval-live.ts <photoDir> [out.json] [--tiered]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { llmLive, zhihuLive } from '../server/config.ts'
import { identify } from '../server/pipeline.ts'
import { evaluateScan } from './eval-scan.ts'
import { cardMetrics, summarizeCards } from './eval-metrics.ts'

const args = process.argv.slice(2)
const [dir, out] = args.filter(a => a !== '--tiered')
const mode = args.includes('--tiered') ? 'tiered-v1' : undefined
if (!dir || !llmLive() || !zhihuLive()) {
  console.error('usage: npx tsx scripts/eval-live.ts <photoDir> [out.json] [--tiered]  (needs LLM_API_KEY and ZHIHU_ACCESS_SECRET)')
  process.exit(1)
}

const files = readdirSync(dir)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b))

type Row = Record<string, unknown> & Partial<ReturnType<typeof cardMetrics>>
const rows: Row[] = []
for (const f of files) {
  const mime = f.toLowerCase().endsWith('.png') ? 'image/png' : f.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/jpeg'
  const image = `data:${mime};base64,${readFileSync(join(dir, f)).toString('base64')}`
  const row: Row = { file: f }
  const start = Date.now()
  try {
    const id = await identify(image, undefined, undefined, '', undefined, mode)
    row.identifyMs = Date.now() - start
    row.searchPlan = id.searchPlan
    Object.assign(row, { kind: id.kind, media: id.media, label: id.label, names: id.queryNames, scene: id.scene, remark: id.remark })
    if (id.kind === 'object') {
      const { result: p, batches, stop, continuous, searchMs, pickMs } = await evaluateScan(id)
      const first = batches[0]
      Object.assign(row, { batches, stop, searchMs, pickMs, usedName: first?.names.at(-1),
        candidates: first?.count ?? 0, retried: batches.length > 1, queries: batches.reduce((n, b) => n + b.queries.length, 0) })
      if (p?.story) Object.assign(row, cardMetrics(p, id.label, continuous))
      if (p) Object.assign(row, {
        match: p.match,
        excerpt: p.story?.excerpt ?? null,
        excerptSource: p.story?.excerptSource ?? null,
        author: p.story?.author ?? null,
        votes: p.story?.votes ?? null,
        url: p.story?.url ?? null,
        title: p.story?.title ?? null,
        note: p.note,
        question: p.question,
      })
    }
  } catch (e) {
    row.error = e instanceof Error ? e.message : String(e)
  }
  row.totalMs = Date.now() - start
  rows.push(row)
  console.log(
    `\n## ${f}  [${row.kind}${row.media ? `/${row.media}` : ''}] ${row.label} ${JSON.stringify(row.names)}  id=${row.identifyMs}ms search=${row.searchMs}ms(n=${row.candidates}) pick=${row.pickMs}ms`,
  )
  console.log(`  看山: ${row.remark}`)
  if (row.error) console.log(`  ERROR: ${row.error}`)
  if (row.excerpt) {
    console.log(`  摘录(${row.excerptSource}): ${row.excerpt}`)
    console.log(`  作者: ${row.author || '（空）'}  赞 ${row.votes}  《${row.title}》`)
  }
  if (row.stop && !row.excerpt) console.log(`  查找结束: ${row.stop}`)
  if (row.note) console.log(`  读后: ${row.note}\n  问: ${row.question}`)
}

if (out) writeFileSync(out, JSON.stringify(rows, null, 1), 'utf-8')
const ok = rows.filter((r) => r.excerpt).length
const ms = (k: string) =>
  rows
    .map((r) => r[k] as number)
    .filter((x) => typeof x === 'number')
    .sort((a, b) => a - b)
const med = (xs: number[]) => xs[Math.floor(xs.length / 2)]
const totals = rows.filter(r => r.kind === 'object' && !r.error).map(r => Number(r.totalMs)).sort((a, b) => a - b)
summarizeCards(rows.filter(r => r.excerpt))
console.log(`\n--- ${ok}/${rows.length} photos got a story, ERROR ${rows.filter(r => r.error).length} ---`)
console.log(`median ms: identify ${med(ms('identifyMs'))}, search ${med(ms('searchMs'))}, pick ${med(ms('pickMs'))}, total ${med(totals)} (p90 ${totals[Math.floor(totals.length * 0.9)]}, max ${totals.at(-1)})`)
