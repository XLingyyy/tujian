import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Agent, request, type IncomingMessage, type Server } from 'node:http'
import test, { type TestContext } from 'node:test'
import { serve } from '@hono/node-server'
import { deferred, isolate } from './test-support.ts'

isolate({ IDENTIFY_ADMISSION_LIMIT: '1', MODEL_DEADLINE_MS: '200' })
const { app } = await import('./app.ts')
const { config } = await import('./config.ts')
const body = JSON.stringify({ image: 'data:image/jpeg;base64,YQ==', hint: '杯子' })

async function fixture(t: TestContext) {
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }) as Server
  const agent = new Agent({ keepAlive: true })
  t.after(async () => {
    agent.destroy()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  if (!server.listening) await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const port = address.port
  function upload(headers: Record<string, string> = {}) {
    const req = request({ hostname: '127.0.0.1', port, path: '/api/identify',
      method: 'POST', agent, headers, signal: AbortSignal.timeout(4000) })
    const response = new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      req.on('error', reject)
      req.on('response', async res => {
        try {
          const chunks: Buffer[] = []
          for await (const data of res) chunks.push(data)
          resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        } catch (e) { reject(e) }
      })
    })
    return { req, response }
  }
  async function normal() {
    const { req, response } = upload()
    req.end(body)
    assert.equal((await response).body.label, '杯子')
  }
  return { server, upload, normal }
}

for (const framing of ['Content-Length', 'chunked']) {
  test(`identify upload deadline releases admission and closes unfinished ${framing} input`, async t => {
    const { server, upload, normal } = await fixture(t)
    const incoming = deferred<IncomingMessage>()
    server.once('request', incoming.resolve)
    const { req, response } = upload(framing === 'chunked' ? {} : { 'Content-Length': String(Buffer.byteLength(body)) })
    req.write(body.slice(0, 5))
    const first = await incoming.promise
    const closed = once(first.socket, 'close')
    const started = Date.now()
    assert.equal(first.headers['transfer-encoding'], framing === 'chunked' ? 'chunked' : undefined)
    const r = await response
    assert.equal(r.status, 504)
    assert.equal(r.body.code, 'upstream_timeout')
    assert.ok(Date.now() - started < 1200, 'the application deadline must finish the response')
    assert.equal(first.complete, false)
    // A late chunk arrives during the adapter's drain period. Leave final cleanup to the server.
    const late = once(first, 'data', { signal: AbortSignal.timeout(1500) })
    req.write('e')
    await late
    await normal()
    await closed
    assert.ok(Date.now() - started < 1800, 'cleanup should precede the client timeout')
    assert.ok(first.destroyed)
  })
}

test('disconnect releases admission before the deadline; byte limit and valid JSON use the same HTTP entry', async t => {
  const { server, upload, normal } = await fixture(t)
  const original = config.modelDeadlineMs
  config.modelDeadlineMs = 8000
  t.after(() => { config.modelDeadlineMs = original })
  const incoming = deferred<IncomingMessage>()
  server.once('request', incoming.resolve)
  const disconnected = upload()
  const failure = assert.rejects(disconnected.response)
  disconnected.req.write('{')
  const first = await incoming.promise
  const closed = new Promise<void>(resolve => first.socket.once('close', () => resolve()))
  disconnected.req.destroy()
  await failure
  await closed
  await normal()
  const max = 3 * 1024 * 1024
  const declared = upload({ 'Content-Length': String(max + 1) })
  declared.req.flushHeaders()
  assert.equal((await declared.response).status, 413)
  declared.req.destroy()
  const chunked = upload()
  chunked.req.write(Buffer.alloc(max))
  chunked.req.end('x')
  assert.equal((await chunked.response).status, 413)
  const malformed = upload()
  malformed.req.end('{')
  assert.equal((await malformed.response).body.code, 'invalid_request')
  await normal()
})
