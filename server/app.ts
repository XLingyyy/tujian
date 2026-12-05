import { serveStatic } from '@hono/node-server/serve-static'
import type { HttpBindings } from '@hono/node-server'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import type { CandidateResult, ChatTurn, Health, Media, MemoryItem, ReplyRequest, StoryMatch, ZhihuUser } from '../shared/types.ts'
import { authorizeUrl, login, oauthLive } from './auth.ts'
import { config, llmLive, zhihuLive } from './config.ts'
import { fixtureObjects } from './fixtures.ts'
import { MEDIA, TITLE_MAX, findCandidates, identify, pick, reply } from './pipeline.ts'
import { ApiError } from './errors.ts'
import { IpLimiter } from './limits.ts'
import { readCandidates } from './candidate.ts'
import { parseSongName } from './song.ts'
import { originMatcher, remaining, Semaphore, timedSignal, type RequestTime } from './util.ts'

const NAME_MAX = TITLE_MAX + 20 // a song searches as 歌手的《歌名》
export const app = new Hono<{ Bindings: Partial<HttpBindings>; Variables: { time: RequestTime; bodyText: string } }>()

// --- CORS: the public page is hosted on AiWorks (static), the API here on CloudBase. ---
const allowOrigin = originMatcher(process.env.CORS_ORIGINS || 'https://*.aiworks.site,http://localhost:*,http://127.0.0.1:*')
app.use('/api/*', cors({ origin: (o) => (allowOrigin(o) ? o : null), allowMethods: ['GET', 'POST'], allowHeaders: ['Content-Type'], exposeHeaders: ['Retry-After', 'X-Search-Partial'], maxAge: 600 }))

// --- tiny per-IP limiter so a public demo can't burn the LLM / Zhihu quota ---
const limiter = new IpLimiter(config.ipWindowMs, config.ipLimit)
const uploads = new Semaphore(config.identifyAdmission, 0, 0)
app.use('/api/*', async (c, next) => {
  if (c.req.method === 'GET' && c.req.path === '/api/health') return next()
  const ip = c.req.header('x-forwarded-for')?.split(',')[0].trim() || c.req.header('x-real-ip') || 'local'
  limiter.take(ip)
  // signing in does not use the lookup budget or its upstreams: it stays available while lookups are paused
  if (c.req.path === '/api/auth/login') {
    c.set('time', { deadline: Date.now() + 15000, signal: c.req.raw.signal })
    return next()
  }
  if (config.paused || (config.requireLive && (!zhihuLive() || !llmLive()))) throw new ApiError('service_unavailable')
  const deadlineMs = c.req.path === '/api/candidates' ? config.searchDeadlineMs : config.modelDeadlineMs
  const time = { deadline: Date.now() + deadlineMs, signal: c.req.raw.signal }
  c.set('time', time)
  if (c.req.method === 'POST' && c.req.path === '/api/identify') return uploads.run(time, next)
  return next()
})
const maxBodyBytes = 3 * 1024 * 1024
app.use('/api/*', async (c, next) => {
  const tooLarge = () => c.json({ ok: false, error: '图片太大了' }, 413)
  if (Number(c.req.header('Content-Length')) > maxBodyBytes) return tooLarge()
  const stream = c.req.raw.body
  if (!stream) return next()
  const time = c.get('time')
  const timer = timedSignal(time)
  const reader = stream.getReader()
  // Cancel settles a pending read. Node's adapter drains/closes incoming after response finish.
  // Waiting for the underlying transport here would delay both the response and slot release.
  const cancel = () => { void reader.cancel().catch(() => {}) }
  timer.signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  let finished = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      timer.signal.throwIfAborted()
      remaining(time)
      if (done) { finished = true; break }
      bytes += value.byteLength
      if (bytes > maxBodyBytes) return tooLarge()
      text += decoder.decode(value, { stream: true })
    }
    c.set('bodyText', text + decoder.decode())
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw new ApiError('invalid_request')
  } finally {
    timer.dispose()
    timer.signal.removeEventListener('abort', cancel)
    if (!finished) {
      cancel()
      const incoming = c.env?.incoming
      if (incoming && !incoming.destroyed && !incoming.complete) {
        // The adapter bounds the socket drain. On Node a closed socket can still leave
        // IncomingMessage's Web-stream bridge waiting for EOF after the response finished.
        const socket = incoming.socket
        const close = () => incoming.destroy()
        if (socket.destroyed) close()
        else {
          socket.once('close', close)
          incoming.once('end', () => socket.off('close', close))
        }
      }
    }
    reader.releaseLock()
  }
  return next()
})

function fail(c: Context, e: unknown) {
  const error = e instanceof ApiError ? e : new ApiError('internal')
  console.warn('[api]', c.req.path, error.code)
  if (error.retryAfterSeconds !== undefined) c.header('Retry-After', String(error.retryAfterSeconds))
  return c.json({ ok: false, error: error.message, code: error.code,
    ...(error.retryAfterSeconds !== undefined && { retryAfterSeconds: error.retryAfterSeconds }) }, error.status)
}
app.onError((e, c) => fail(c, e))

async function readBody<T>(c: Context): Promise<T> {
  let body
  try { body = JSON.parse(c.get('bodyText')) } catch { throw new ApiError('invalid_request') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_request')
  return body
}

const strings = (x: unknown, max: number, len: number) =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, max).map((s) => s.slice(0, len)) : []

// A 60-unit title plus the full 20-unit artist and 的《》 still identifies a same-name song.
const searchNames = (x: unknown, tiered: boolean) => {
  if (!tiered) return strings(x, 3, NAME_MAX)
  return strings(x, 3, NAME_MAX + 3).map(n =>
    /^.{1,20}的《.{1,60}》$/u.test(n) ? n : n.slice(0, NAME_MAX))
}

function readMatch(raw: unknown, media: Media, label: string): StoryMatch | undefined {
  if (raw === undefined) return
  if (!raw || typeof raw !== 'object') throw new ApiError('invalid_request')
  const { kind, topic } = raw as Partial<StoryMatch>
  if (kind === 'similar') {
    const song = media === 'song' && parseSongName(topic, label)
    if (!song) throw new ApiError('invalid_request')
    return { kind, topic: song.name }
  }
  if ((kind !== 'exact' && kind !== 'category' && kind !== 'prototype') || (media && kind !== 'exact')
    || typeof topic !== 'string' || !topic.trim() || topic.trim().length > TITLE_MAX) throw new ApiError('invalid_request')
  return { kind, topic: topic.trim() }
}

const memoryOf = (x: unknown): MemoryItem[] =>
  Array.isArray(x)
    ? x
        .filter((m) => m && typeof m.label === 'string' && typeof m.note === 'string')
        .slice(-12)
        .map((m) => ({ label: m.label.slice(0, TITLE_MAX), note: m.note.slice(0, 60) }))
    : []

app.get('/api/health', (c) =>
  c.json<Health>({ zhihu: zhihuLive() ? 'live' : 'mock', llm: llmLive() ? 'live' : 'mock', mockObjects: llmLive() && zhihuLive() ? [] : fixtureObjects(), models: { vision: config.visionModel, text: config.textModel },
    ...(oauthLive() && { oauth: { authorizeUrl: authorizeUrl() } }) }),
)

// 知乎登录: the page posts the authorization code it was redirected back with; it gets the public profile only.
app.post('/api/auth/login', async (c) => {
  const { code } = await readBody<{ code?: unknown }>(c)
  if (typeof code !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(code)) throw new ApiError('invalid_request', undefined, '知乎登录没成功，再试一次')
  const user = await login(code, c.get('time'))
  return c.json<{ ok: true; user: ZhihuUser }>({ ok: true, user })
})

app.post('/api/identify', async (c) => {
  const t = Date.now()
  const { image, images, hint, note, matchMode } = await readBody<{ image?: string; images?: unknown; hint?: string; note?: unknown; matchMode?: unknown }>(c)
  const isImage = (x: unknown): x is string => typeof x === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(x)
  if (!isImage(image)) throw new ApiError('invalid_request', undefined, '没收到图片')
  const extra = Array.isArray(images) ? images.filter(isImage).slice(0, 2) : [] // more shots of the same scene
  const line = typeof note === 'string' ? note.trim().slice(0, 100) : ''
  const result = await identify([image, ...extra], typeof hint === 'string' ? hint : undefined, undefined, line, c.get('time'), matchMode === 'tiered-v1' ? matchMode : undefined)
  console.log(`[identify] ${Date.now() - t}ms imgs=${1 + extra.length}${line ? ' +note' : ''} kind=${result.kind}${result.media ? `/${result.media}` : ''} label=${result.label} names=${result.queryNames.join('/')}`)
  return c.json({ ok: true, ...result })
})

app.post('/api/candidates', async (c) => {
  const t = Date.now()
  const body = await readBody<{ names?: unknown; exclude?: unknown; matchMode?: unknown }>(c)
  const names = searchNames(body.names, body.matchMode === 'tiered-v1').map(n => n.trim()).filter(Boolean) // a song searches as "歌名 歌手"
  if (!names.length) throw new ApiError('invalid_request', undefined, '缺少物品名')
  const exclude = Array.isArray(body.exclude)
    ? [...new Set(body.exclude.filter((id): id is string => typeof id === 'string').map((id) => id.slice(0, 300)).reverse())].slice(0, 500)
    : []
  const mode = body.matchMode === 'tiered-v1' ? body.matchMode : undefined
  const { candidates, usedName, queries, partial, attemptedNames, hasUndelivered, continueNames } = await findCandidates(names, exclude, c.get('time'), mode)
  if (partial) c.header('X-Search-Partial', '1')
  console.log(`[candidates] ${Date.now() - t}ms name=${usedName} n=${candidates.length} partial=${partial}`)
  return c.json<CandidateResult & { ok: true }>({ ok: true, candidates, usedName, queries, searchMeta: { attemptedNames, partial, hasUndelivered, ...(mode && { continueNames }) } })
})

app.post('/api/pick', async (c) => {
  const t = Date.now()
  const body = await readBody<{ label?: string; names?: unknown; candidates?: unknown; memory?: unknown; scene?: unknown; media?: unknown; note?: unknown; match?: unknown }>(c)
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, TITLE_MAX) : ''
  const candidates = readCandidates(body.candidates)
  if (!label) throw new ApiError('invalid_request', undefined, '缺少物品名')
  const scene = typeof body.scene === 'string' ? body.scene.slice(0, 60) : ''
  const media = MEDIA.includes(body.media as never) ? (body.media as Media) : ''
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 100) : ''
  const result = await pick(label, searchNames(body.names, body.match !== undefined), candidates, scene, media, note, c.get('time'), readMatch(body.match, media, label)) // body.memory ignored on purpose (see pickMessages)
  console.log(`[pick] ${Date.now() - t}ms label=${label} chosen=${result.story ? result.story.url.split('?')[0] : 'none'} src=${result.story?.excerptSource ?? '-'}`)
  return c.json({ ok: true, ...result })
})

app.post('/api/reply', async (c) => {
  const b = await readBody<Partial<ReplyRequest> & { question?: unknown; answer?: unknown }>(c)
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
  if (turns.at(-1)?.by !== 'user' || !turns.at(-1)?.text) throw new ApiError('invalid_request', undefined, '没收到回答')
  const label = s(b.label, TITLE_MAX)
  const media = b.media === undefined ? (b.match?.kind === 'similar' ? 'song' : '') : b.media
  if (media !== '' && !MEDIA.includes(media)) throw new ApiError('invalid_request')
  const match = readMatch(b.match, media, label)
  const result = await reply(label, s(b.excerpt, 300), turns, memoryOf(b.memory), s(b.note, 100).trim(), c.get('time'), match)
  return c.json({ ok: true, ...result })
})

// --- production: serve the built web app (dist/web) from the same process ---
app.use('/*', serveStatic({ root: './dist/web' }))
app.get('*', serveStatic({ path: './dist/web/index.html' }))
