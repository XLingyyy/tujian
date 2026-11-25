import { config } from './config.ts'
import { ApiError, upstreamRateLimit } from './errors.ts'
import { AttemptBudget } from './limits.ts'
import { fetchJson, parseJsonObject, Semaphore, type RequestTime } from './util.ts'

const gate = new Semaphore(config.modelConcurrency, config.modelQueue, config.queueWaitMs)
const attempts = new AttemptBudget(config.windowMs, config.modelBurst, config.modelDaily)

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export interface Msg {
  role: 'system' | 'user' | 'assistant'
  content: string | Part[]
}

export interface Usage {
  model: string
  ms: number
  cost?: number // USD, OpenRouter only
  promptTokens?: number
  completionTokens?: number
}
let usageHook: ((u: Usage) => void) | null = null
/** Eval scripts use this to total cost and latency per model. */
export const onUsage = (fn: ((u: Usage) => void) | null) => {
  usageHook = fn
}

/** OpenAI-compatible chat call that must return a JSON object. Works with OpenRouter, 百炼, 智谱. */
export async function chatJson<T>(
  model: string,
  messages: Msg[],
  opts: { maxTokens?: number; temperature?: number; validate?: (x: T) => boolean; time?: RequestTime } = {},
  retryBadJson = true,
): Promise<T> {
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: opts.temperature ?? 0.4,
    max_tokens: opts.maxTokens ?? 800,
    response_format: { type: 'json_object' },
  }
  // qwen3.x-flash etc. are reasoning models: left on, they spend max_tokens thinking and return
  // empty content (finish=length). Off = 2.9s & ~$0.00003 per identify in tests (2026-11-17).
  // OpenRouter directly, or through our relay (which only forwards to OpenRouter): same request extras
  const openrouter = config.llmBaseUrl.includes('openrouter.ai') || !!config.llmRelayToken
  if (openrouter && config.reasoning !== 'omit') {
    body.reasoning = config.reasoning === 'off' ? { enabled: false } : { effort: config.reasoning, exclude: true }
  }
  if (openrouter) body.usage = { include: true } // returns usage.cost (USD)
  const time = opts.time ?? { deadline: Date.now() + config.modelDeadlineMs }
  const payload = JSON.stringify(body)
  for (let i = 0; ; i++) {
    const enqueued = Date.now()
    const json = await gate.run(time, async () => {
      if (config.paused) throw new ApiError('service_unavailable')
      const started = Date.now()
      const { res, body: data } = await fetchJson<{
        choices?: { message?: { content?: string } }[]
        error?: { code?: number | string; type?: string }
        usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number }
      }>(`${config.llmBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.llmKey}`,
          'Content-Type': 'application/json',
          ...(config.llmRelayToken && { 'X-Relay-Token': config.llmRelayToken }),
        },
        body: payload,
      }, time, config.modelAttemptMs, () => attempts.take())
      const code = data?.error?.code
      if (res.status === 402 || Number(code) === 402 || code === 'insufficient_quota' || data?.error?.type === 'insufficient_quota') {
        throw new ApiError('budget_exhausted')
      }
      if (res.status === 429) throw upstreamRateLimit(res.headers)
      const content = data?.choices?.[0]?.message?.content
      if (!res.ok || data?.error || typeof content !== 'string') {
        // status and the provider's error only (no prompt, no key): enough to tell a block, a bad model id or an outage
        const e = data?.error as { code?: unknown; type?: unknown; message?: unknown } | undefined
        console.warn(`[llm] ${model} HTTP ${res.status} ${String(e?.code ?? '')} ${String(e?.type ?? '')} ${String(e?.message ?? (typeof content === 'string' ? '' : 'no content')).slice(0, 160)}`)
        // who answered (OpenRouter's Cloudflare edge or something on the way): response headers that carry no secrets
        const h = (k: string) => res.headers.get(k) ?? '-'
        console.warn(`[llm] answered by url=${res.url} server=${h('server')} cf-ray=${h('cf-ray')} via=${h('via')} content-type=${h('content-type')} x-cache=${h('x-cache')}`)
        throw new ApiError('upstream_invalid')
      }
      const u = data?.usage
      const ms = Date.now() - started
      console.log(`[llm] ${model} ${ms}ms queue=${started - enqueued}ms${typeof u?.cost === 'number' ? ` $${u.cost.toFixed(5)}` : ''}`)
      usageHook?.({ model, ms, cost: u?.cost, promptTokens: u?.prompt_tokens, completionTokens: u?.completion_tokens })
      return content
    })
    try {
      const parsed = parseJsonObject<T>(json)
      if (!opts.validate || opts.validate(parsed)) return parsed
    } catch {
      // A malformed reply and an invalid schema share a single retry allowance.
    }
    if (!retryBadJson || i > 0) throw new ApiError('upstream_invalid')
    console.warn('[llm] invalid model output, retrying once')
  }
}
