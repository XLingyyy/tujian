import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before } from 'node:test'
import type { Candidate } from '../shared/types.ts'

export function sample(n = 1): Candidate {
  const id = 'https://www.zhihu.com/answer/' + n
  return { id, url: 'https://www.zhihu.com/question/7/answer/' + n + '?utm_source=demo&utm_medium=test',
    title: '一次合成经历', text: '我在山里休息时拿出自己的杯子喝了一口水。'.repeat(4),
    author: '', avatar: '', votes: 2, comments: 0, contentType: 'Answer', editTime: 123 }
}

// Run before any dynamic import of config/app. Each test file runs in its own Node process.
export function isolate(overrides: Record<string, string> = {}) {
  const cwd = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), 'tujian-test-'))
  // Keep the compiler's child processes in the original directory on Windows.
  // Route config's loadEnvFile only to the test file, then switch cwd for fixture/static reads.
  const loadEnvFile = process.loadEnvFile
  writeFileSync(join(dir, '.env'), '')
  process.loadEnvFile = () => loadEnvFile(join(dir, '.env'))
  before(() => process.chdir(dir))
  for (const key of Object.keys(process.env)) {
    if (/^(MODEL_|SEARCH_|ATTEMPT_|IP_|QUEUE_|IDENTIFY_|LOOKUP_|REQUIRE_LIVE|ZHIHU_|LLM_|VISION_MODEL|TEXT_MODEL|CORS_ORIGINS)/.test(key)) delete process.env[key]
  }
  Object.assign(process.env, { NODE_ENV: 'test', ...overrides })
  globalThis.fetch = async () => { throw new Error('Unexpected fetch in offline test') }
  mkdirSync(join(dir, 'data'))
  mkdirSync(join(dir, 'dist/web'), { recursive: true })
  writeFileSync(join(dir, 'dist/web/index.html'), 'offline collection')
  writeFileSync(join(dir, 'data/fixtures.json'), JSON.stringify({ objects: { 杯子: [
    { ...sample(), live: true, label: { usable: true, quote: sample().text.slice(0, 40) } },
  ] } }))
  after(async () => {
    process.chdir(cwd)
    process.loadEnvFile = loadEnvFile
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  })
  return dir
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
export const flush = () => new Promise<void>(resolve => setImmediate(resolve))
export const assertCode = (promise: Promise<unknown>, code: string) => assert.rejects(promise, { code })
export const modelResponse = (raw: string) => Response.json({ choices: [{ message: { content: raw } }] })
