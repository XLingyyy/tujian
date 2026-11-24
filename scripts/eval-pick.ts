// Evaluate the pick prompt against the round-5 human labels (data/fixtures.json).
// Needs LLM_API_KEY. Zhihu is not called: candidates come from fixtures.
// Usage: [TEXT_MODEL=...] npx tsx scripts/eval-pick.ts [objects=all] [concurrency=4]
import { cardMetrics, summarizeCards } from './eval-metrics.ts'
import { prepareCandidate } from '../server/candidate.ts'
import { config, llmLive } from '../server/config.ts'
import { fixtureCandidates, fixtureObjects } from '../server/fixtures.ts'
import { pick } from '../server/pipeline.ts'

if (!llmLive()) {
  console.error('LLM_API_KEY missing in .env')
  process.exit(1)
}

const objects = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : fixtureObjects()
const conc = Number(process.argv[3] ?? 4)

interface Row extends Partial<ReturnType<typeof cardMetrics>> {
  obj: string
  ms: number
  status: 'OK' | 'WRONG' | 'NONE' | 'ERROR'
  why: string
  src?: string
  excerpt?: string
  note?: string
  question?: string
  author?: string
  available: number // usable stories among candidates per labels
}

async function one(obj: string): Promise<Row> {
  const all = fixtureCandidates(obj).flatMap(f => {
    const c = prepareCandidate(f)
    return c ? [{ ...c, label: f.label }] : []
  })
  // same filter and ordering as findCandidates(): answers first
  const cands = [...all.filter((c) => c.contentType === 'Answer'), ...all.filter((c) => c.contentType !== 'Answer')].slice(0, 16)
  const candidates = cands.map(({ label: _b, ...c }) => c)
  const available = cands.filter((c) => c.label.usable).length
  const t = Date.now()
  try {
    const res = await pick(obj, [obj], candidates)
    const ms = Date.now() - t
    if (!res.story) return { obj, ms, status: 'NONE', why: res.note, question: res.question, available }
    const f = cands.find((c) => c.url === res.story!.url)
    return {
      obj,
      ms,
      status: f?.label.usable ? 'OK' : 'WRONG',
      ...cardMetrics(res, obj, !!f?.text.includes(res.story.excerpt)),
      why: f?.label.usable ? 'usable' : `${f?.label.type}/${f?.label.role}`,
      src: res.story.excerptSource,
      excerpt: res.story.excerpt,
      note: res.note,
      question: res.question,
      author: res.story.author,
      available,
    }
  } catch (e) {
    return { obj, ms: Date.now() - t, status: 'ERROR', why: `${e instanceof Error ? e.message : e}`, available }
  }
}

const rows: Row[] = []
const queue = [...objects]
await Promise.all(
  Array.from({ length: conc }, async () => {
    while (queue.length) rows.push(await one(queue.shift()!))
  }),
)
rows.sort((a, b) => a.obj.localeCompare(b.obj, 'zh'))
for (const r of rows) {
  const tag = r.status.padEnd(5)
  console.log(`${tag} ${r.obj}(${r.available}可用) ${r.ms}ms ${r.why} ${r.src ?? ''} ${r.excerpt ? `| ${r.excerpt.length}字 ${r.excerpt}` : ''}`)
  if (r.note) console.log(`      读后: ${r.note}   问: ${r.question}   mood=${r.mood ?? '缺省'} truncated=${r.excerptTruncated}`)
}
const n = rows.length
const ok = rows.filter((r) => r.status === 'OK').length
const wrong = rows.filter((r) => r.status === 'WRONG').length
const none = rows.filter((r) => r.status === 'NONE').length
const errors = rows.filter(r => r.status === 'ERROR').length
const missed = rows.filter(r => r.status === 'NONE' && r.available > 0).length
const verb = rows.filter((r) => r.src === 'model').length
const ms = rows.map((r) => r.ms).sort((a, b) => a - b)
console.log(`\n=== ${config.textModel} ===`)
console.log(`OK ${ok}/${n}  WRONG ${wrong}/${n}  NONE ${none}/${n} (有可用候选 ${missed})  ERROR ${errors}/${n}  | precision ${ok}/${ok + wrong}  | model excerpt ${verb}/${ok + wrong}`)
summarizeCards(rows.filter(r => r.src))
console.log(`latency p50 ${ms[Math.floor(n / 2)]}ms p90 ${ms[Math.floor(n * 0.9)]}ms`)
