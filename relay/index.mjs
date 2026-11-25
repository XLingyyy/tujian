// 万物图鉴 · OpenRouter 中转（腾讯云函数 Web 函数，新加坡）。2026-11-25
//
// 为什么有它：OpenRouter 拒绝从 CloudBase 上海（大陆机房 IP）发来的 API 请求（HTTP 400 "Request path cannot be relayed"，
// 由 OpenRouter 的 Cloudflare 节点返回）。CloudBase → 这里 → OpenRouter，OpenRouter 看到的是新加坡的 IP。
//
// 只做一件事：把带对口令的请求原样转给 openrouter.ai 的两个固定路径，不碰内容，不记录内容。
// - 口令：请求头 X-Relay-Token 必须等于环境变量 RELAY_TOKEN（没配口令时一律拒绝），防止别人拿它当免费代理。
// - OpenRouter 的 key 由调用方带在 Authorization 里，这里不保存任何 key。
// 零依赖，Node 18+（自带 fetch）。云函数 Web 函数监听 9000 端口（scf_bootstrap 启动）。
import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'

const PORT = Number(process.env.PORT || 9000)
const TOKEN = process.env.RELAY_TOKEN || ''
const UPSTREAM = 'https://openrouter.ai'
const ROUTES = new Set(['POST /api/v1/chat/completions', 'GET /api/v1/key'])
const MAX_BODY = 4 * 1024 * 1024 // 识图请求带 base64 图片，后端自己限 3 MB
const TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 55_000) // 函数执行超时要设得比它长（控制台 60 秒）

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function tokenOk(got) {
  if (!TOKEN || typeof got !== 'string') return false
  const a = Buffer.from(got)
  const b = Buffer.from(TOKEN)
  return a.length === b.length && timingSafeEqual(a, b)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('too large'), { status: 413 }))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

createServer(async (req, res) => {
  const started = Date.now()
  const path = (req.url || '/').split('?')[0]
  const route = `${req.method} ${path}`
  let status = 0
  try {
    if (req.method === 'GET' && path === '/') return json(res, 200, { ok: true, relay: 'openrouter' })
    if (!TOKEN) return json(res, (status = 503), { error: { message: 'relay not configured' } })
    if (!tokenOk(req.headers['x-relay-token'])) return json(res, (status = 401), { error: { message: 'bad relay token' } })
    if (!ROUTES.has(route)) return json(res, (status = 404), { error: { message: 'not relayed' } })

    const body = req.method === 'POST' ? await readBody(req) : undefined
    const headers = { Authorization: req.headers.authorization || '' }
    if (body) headers['Content-Type'] = req.headers['content-type'] || 'application/json'
    const up = await fetch(UPSTREAM + path, { method: req.method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
    const out = Buffer.from(await up.arrayBuffer())
    status = up.status
    const keep = { 'Content-Type': up.headers.get('content-type') || 'application/json' }
    const retry = up.headers.get('retry-after')
    if (retry) keep['Retry-After'] = retry
    res.writeHead(up.status, keep)
    res.end(out)
  } catch (e) {
    const timeout = e?.name === 'TimeoutError'
    status = e?.status || (timeout ? 504 : 502)
    // 只回错误类型和网络错误码，便于后端日志判断是哪一段断了
    if (!res.headersSent) json(res, status, { error: { message: timeout ? 'relay upstream timeout' : 'relay upstream error', code: e?.cause?.code || e?.name || '' } })
    else res.destroy()
  } finally {
    console.log(`[relay] ${route} ${status} ${Date.now() - started}ms`) // 不记内容、不记 key
  }
}).listen(PORT, '0.0.0.0', () => console.log(`[relay] listening on ${PORT}`))
