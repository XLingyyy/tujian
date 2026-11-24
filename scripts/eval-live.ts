// Run the real chain (identify -> Zhihu search -> pick) on a folder of photos, serially.
// Photos should already be resized like the web app does (<=1024px JPEG).
// Usage: npx tsx scripts/eval-live.ts <photoDir> [out.json]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { llmLive, zhihuLive } from '../server/config.ts'
import { findCandidates, identify, pick } from '../server/pipeline.ts'

const dir = process.argv[2]
const out = process.argv[3]
if (!dir || !llmLive() || !zhihuLive()) {
  console.error('usage: npx tsx scripts/eval-live.ts <photoDir> [out.json]  (needs LLM_API_KEY and ZHIHU_ACCESS_SECRET)')
  process.exit(1)
}

const files = readdirSync(dir)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b))

const rows: Record<string, unknown>[] = []
for (const f of files) {
  const mime = f.toLowerCase().endsWith('.png') ? 'image/png' : f.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/jpeg'
  const image = `data:${mime};base64,${readFileSync(join(dir, f)).toString('base64')}`
  const row: Record<string, unknown> = { file: f }
  try {
    let t = Date.now()
    const id = await identify(image)
    row.identifyMs = Date.now() - t
    Object.assign(row, { kind: id.kind, media: id.media, label: id.label, names: id.queryNames, scene: id.scene, remark: id.remark })
    if (id.kind === 'object') {
      t = Date.now()
      const c = await findCandidates(id.queryNames, [])
      row.searchMs = Date.now() - t
      row.usedName = c.usedName
      row.candidates = c.candidates.length
      t = Date.now()
      let p = await pick(id.label, id.queryNames, c.candidates, id.scene, id.media)
      // same as the web client (ScanFlow): nothing usable -> one retry with the other names
      if (!p.story && id.queryNames.length > 1) {
        const more = await findCandidates(id.queryNames.slice(1), c.candidates.map((x) => x.id))
        if (more.candidates.length) p = await pick(id.label, id.queryNames, more.candidates, id.scene, id.media)
        row.retried = true
      }
      row.pickMs = Date.now() - t
      Object.assign(row, {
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
  if (row.kind === 'object') console.log(`  读后: ${row.note}\n  问: ${row.question}`)
}

if (out) writeFileSync(out, JSON.stringify(rows, null, 1), 'utf-8')
const ok = rows.filter((r) => r.excerpt).length
const ms = (k: string) =>
  rows
    .map((r) => r[k] as number)
    .filter((x) => typeof x === 'number')
    .sort((a, b) => a - b)
const med = (xs: number[]) => xs[Math.floor(xs.length / 2)]
const totals = rows.filter((r) => r.pickMs).map((r) => (r.identifyMs as number) + (r.searchMs as number) + (r.pickMs as number)).sort((a, b) => a - b)
console.log(`\n--- ${ok}/${rows.length} photos got a story ---`)
console.log(`median ms: identify ${med(ms('identifyMs'))}, search ${med(ms('searchMs'))}, pick ${med(ms('pickMs'))}, total ${med(totals)} (max ${totals.at(-1)})`)
