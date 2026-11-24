import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import type { Candidate, ChatTurn, Health, Media, MemoryItem } from '../shared/types.ts'
import { config, llmLive, zhihuLive } from './config.ts'
import { fixtureObjects } from './fixtures.ts'
import { MEDIA, TITLE_MAX, findCandidates, identify, pick, reply } from './pipeline.ts'
import { originMatcher } from './util.ts'
import { ZhihuError } from './zhihu.ts'

const NAME_MAX = TITLE_MAX + 20 // a song searches as 歌手的《歌名》
const app = new Hono()

// --- CORS: the public page is hosted on AiWorks (static), the API here on CloudBase. ---
const allowOrigin = originMatcher(process.env.CORS_ORIGINS || 'https://*.aiworks.site,http://localhost:*,http://127.0.0.1:*')
app.use('/api/*', cors({ origin: (o) => (allowOrigin(o) ? o : null), allowMethods: ['GET', 'POST'], allowHeaders: ['Content-Type'], maxAge: 600 }))

// --- tiny per-IP limiter so a public demo can't burn the LLM / Zhihu quota ---
const hits = new Map<string, number[]>()
const WINDOW = 10 * 60_000
const LIMIT = 150 // a scan is 3-5 calls, plus up to 3 chat replies; judges may share one venue IP
app.use('/api/*', async (c, next) => {
  const ip = c.req.header('x-forwarded-for')?.split(',')[0].trim() || c.req.header('x-real-ip') || 'local'
  const now = Date.now()
  const list = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW)
  if (list.length >= LIMIT) return c.json({ ok: false, error: '看山跑累了，过几分钟再来吧', code: 'rate_limited' }, 429)
  list.push(now)
  hits.set(ip, list)
  await next()
})
app.use('/api/*', bodyLimit({ maxSize: 3 * 1024 * 1024, onError: (c) => c.json({ ok: false, error: '图片太大了' }, 413) }))

const fail = (c: Context, e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e)
  console.error('[api]', c.req.path, msg)
  if (e instanceof ZhihuError && e.code === 30001) return c.json({ ok: false, error: '知乎那边有点忙，等几秒再试', code: 'zhihu_busy' }, 503)
  return c.json({ ok: false, error: '出了点问题，再试一次', code: 'internal' }, 500)
}

const strings = (x: unknown, max: number, len: number) =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, max).map((s) => s.slice(0, len)) : []

const memoryOf = (x: unknown): MemoryItem[] =>
  Array.isArray(x)
    ? x
        .filter((m) => m && typeof m.label === 'string' && typeof m.note === 'string')
        .slice(-12)
        .map((m) => ({ label: m.label.slice(0, TITLE_MAX), note: m.note.slice(0, 60) }))
    : []

app.get('/api/health', (c) =>
  c.json<Health>({ zhihu: zhihuLive() ? 'live' : 'mock', llm: llmLive() ? 'live' : 'mock', mockObjects: llmLive() && zhihuLive() ? [] : fixtureObjects(), models: { vision: config.visionModel, text: config.textModel } }),
)

app.post('/api/identify', async (c) => {
  const t = Date.now()
  try {
    const { image, images, hint, note } = await c.req.json<{ image?: string; images?: unknown; hint?: string; note?: unknown }>()
    const isImage = (x: unknown): x is string => typeof x === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(x)
    if (!isImage(image)) return c.json({ ok: false, error: '没收到图片' }, 400)
    const extra = Array.isArray(images) ? images.filter(isImage).slice(0, 2) : [] // more shots of the same scene
    const line = typeof note === 'string' ? note.trim().slice(0, 100) : ''
    const result = await identify([image, ...extra], typeof hint === 'string' ? hint : undefined, undefined, line)
    console.log(`[identify] ${Date.now() - t}ms imgs=${1 + extra.length}${line ? ' +note' : ''} kind=${result.kind}${result.media ? `/${result.media}` : ''} label=${result.label} names=${result.queryNames.join('/')}`)
    return c.json({ ok: true, ...result })
  } catch (e) {
    return fail(c, e)
  }
})

app.post('/api/candidates', async (c) => {
  const t = Date.now()
  try {
    const body = await c.req.json<{ names?: unknown; exclude?: unknown }>()
    const names = strings(body.names, 3, NAME_MAX) // a song searches as "歌名 歌手"
    if (!names.length) return c.json({ ok: false, error: '缺少物品名' }, 400)
    const exclude = Array.isArray(body.exclude)
      ? [...new Set(body.exclude.filter((id): id is string => typeof id === 'string').map((id) => id.slice(0, 300)).reverse())].slice(0, 500)
      : []
    const result = await findCandidates(names, exclude)
    console.log(`[candidates] ${Date.now() - t}ms name=${result.usedName} n=${result.candidates.length}`)
    return c.json({ ok: true, ...result })
  } catch (e) {
    return fail(c, e)
  }
})

app.post('/api/pick', async (c) => {
  const t = Date.now()
  try {
    const body = await c.req.json<{ label?: string; names?: unknown; candidates?: Candidate[]; memory?: unknown; scene?: unknown; media?: unknown; note?: unknown }>()
    const label = typeof body.label === 'string' ? body.label.slice(0, TITLE_MAX) : ''
    const candidates = (Array.isArray(body.candidates) ? body.candidates : []).slice(0, 20).map((x) => ({
      ...x,
      title: String(x.title ?? '').slice(0, 200),
      text: String(x.text ?? '').slice(0, 3000),
    }))
    if (!label) return c.json({ ok: false, error: '缺少物品名' }, 400)
    const scene = typeof body.scene === 'string' ? body.scene.slice(0, 60) : ''
    const media = MEDIA.includes(body.media as never) ? (body.media as Media) : ''
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 100) : ''
    const result = await pick(label, strings(body.names, 3, NAME_MAX), candidates, scene, media, note) // body.memory ignored on purpose (see pickMessages)
    console.log(`[pick] ${Date.now() - t}ms label=${label} chosen=${result.story ? result.story.url.split('?')[0] : 'none'} src=${result.story?.excerptSource ?? '-'}`)
    return c.json({ ok: true, ...result })
  } catch (e) {
    return fail(c, e)
  }
})

app.post('/api/reply', async (c) => {
  try {
    const b = await c.req.json<{ label?: string; excerpt?: string; turns?: unknown; question?: string; answer?: string; memory?: unknown; note?: unknown }>()
    const s = (x: unknown, n: number) => (typeof x === 'string' ? x.slice(0, n) : '')
    // new clients send the whole chat; pages built before 2026-11-18 send one question + one answer
    const turns: ChatTurn[] = Array.isArray(b.turns)
      ? b.turns
          .filter((t) => t && (t.by === 'kanshan' || t.by === 'user') && typeof t.text === 'string' && t.text.trim())
          .slice(-10)
          .map((t) => ({ by: t.by, text: t.text.trim().slice(0, t.by === 'user' ? 300 : 120) }))
      : [
          { by: 'kanshan', text: s(b.question, 60) },
          { by: 'user', text: s(b.answer, 300).trim() },
        ]
    if (turns.at(-1)?.by !== 'user' || !turns.at(-1)?.text) return c.json({ ok: false, error: '没收到回答' }, 400)
    const result = await reply(s(b.label, TITLE_MAX), s(b.excerpt, 300), turns, memoryOf(b.memory), s(b.note, 100).trim())
    return c.json({ ok: true, ...result })
  } catch (e) {
    return fail(c, e)
  }
})

// --- production: serve the built web app (dist/web) from the same process ---
app.use('/*', serveStatic({ root: './dist/web' }))
app.get('*', serveStatic({ path: './dist/web/index.html' }))

// HOST is set to 0.0.0.0 in the container (Dockerfile); locally we keep Node's default.
serve({ fetch: app.fetch, port: config.port, hostname: process.env.HOST || undefined }, (info) => {
  console.log(`[server] ${info.address}:${info.port}  zhihu=${zhihuLive() ? 'live' : 'mock'} llm=${llmLive() ? `live(${config.visionModel})` : 'mock'}`)
  if (!zhihuLive() || !llmLive()) console.warn('[server] WARNING: ZHIHU_ACCESS_SECRET / LLM_API_KEY not set -> mock mode (on a deployed server this means the env vars are missing)')
})
