import { config } from './config.ts'
import { fetchJson, parseJsonObject } from './util.ts'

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
  opts: { maxTokens?: number; temperature?: number; validate?: (x: T) => boolean } = {},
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
  if (config.llmBaseUrl.includes('openrouter.ai') && config.reasoning !== 'omit') {
    body.reasoning = config.reasoning === 'off' ? { enabled: false } : { effort: config.reasoning, exclude: true }
  }
  if (config.llmBaseUrl.includes('openrouter.ai')) body.usage = { include: true } // returns usage.cost (USD)
  const started = Date.now()
  const { res, body: json } = await fetchJson<{
    choices?: { message?: { content?: string }; finish_reason?: string }[]
    error?: { message?: string }
    usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number }
  }>(
    `${config.llmBaseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.llmKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    20_000,
  )
  if (!res.ok || !json?.choices?.[0]?.message?.content) {
    throw new Error(`LLM ${res.status}: ${json?.error?.message ?? `empty reply (finish=${json?.choices?.[0]?.finish_reason})`}`)
  }
  const u = json.usage
  const ms = Date.now() - started
  console.log(`[llm] ${model} ${ms}ms${typeof u?.cost === 'number' ? ` $${u.cost.toFixed(5)}` : ''}`)
  usageHook?.({ model, ms, cost: u?.cost, promptTokens: u?.prompt_tokens, completionTokens: u?.completion_tokens })
  try {
    const parsed = parseJsonObject<T>(json.choices[0].message.content)
    if (opts.validate && !opts.validate(parsed)) throw new Error('LLM response has invalid JSON structure')
    return parsed
  } catch (e) {
    // seed-2.0-mini returned malformed JSON on 1 of 90 benchmark images (2026-11-18): one retry beats a failed scan
    if (!retryBadJson) throw e
    console.warn(`[llm] ${model} returned malformed JSON, retrying once`)
    return chatJson<T>(model, messages, opts, false)
  }
}
