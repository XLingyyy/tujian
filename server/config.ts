try {
  process.loadEnvFile() // Node >= 20.12 / 21.7; reads ./.env if present
} catch {
  /* no .env: rely on real environment variables */
}

const env = (k: string, d = '') => (process.env[k] ?? d).trim()

const integer = (key: string, fallback: number, min = 1) => {
  const raw = env(key)
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > 2_147_483_647) throw new Error('Invalid setting: ' + key)
  return value
}

export const config = {
  requireLive: env('REQUIRE_LIVE', process.env.NODE_ENV === 'production' ? '1' : '0') === '1',
  paused: env('LOOKUP_PAUSED') === '1',
  modelConcurrency: integer('MODEL_CONCURRENCY', 4),
  modelQueue: integer('MODEL_QUEUE_LIMIT', 2, 0),
  identifyAdmission: integer('IDENTIFY_ADMISSION_LIMIT', 6),
  searchCacheBytes: integer('SEARCH_CACHE_BYTES', 8 * 1024 * 1024, 0),
  searchQueue: integer('SEARCH_QUEUE_LIMIT', 12, 0),
  queueWaitMs: integer('QUEUE_WAIT_MS', 3000),
  modelDeadlineMs: integer('MODEL_DEADLINE_MS', 40000),
  modelAttemptMs: integer('MODEL_ATTEMPT_MS', 20000),
  searchDeadlineMs: integer('SEARCH_DEADLINE_MS', 25000),
  searchAttemptMs: integer('SEARCH_ATTEMPT_MS', 10000),
  windowMs: integer('ATTEMPT_WINDOW_MS', 60000),
  modelBurst: integer('MODEL_ATTEMPTS_PER_WINDOW', 120),
  searchBurst: integer('SEARCH_ATTEMPTS_PER_WINDOW', 120),
  modelDaily: integer('MODEL_ATTEMPTS_PER_DAY', 10000, 0),
  searchDaily: integer('SEARCH_ATTEMPTS_PER_DAY', 4800, 0),
  ipWindowMs: integer('IP_WINDOW_MS', 600000),
  ipLimit: integer('IP_REQUEST_LIMIT', 150),
  port: Number(env('PORT', '8787')),
  zhihuSecret: env('ZHIHU_ACCESS_SECRET'),
  llmBaseUrl: env('LLM_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
  llmKey: env('LLM_API_KEY'),
  // OpenRouter refuses API calls from CloudBase's mainland IPs (2026-11-25): calls go through our own relay in Singapore
  // (relay/). Set together with LLM_BASE_URL=<relay>/api/v1; the relay only forwards to OpenRouter and checks this token.
  llmRelayToken: env('LLM_RELAY_TOKEN'),
  // 2026-11-18 benchmark (app/AGENTS.md 模型对比): seed 88/90 at 1.9s; deepseek 26/27 picks at 2.5s, pinned snapshot
  visionModel: env('VISION_MODEL', 'bytedance-seed/seed-2.0-mini'),
  textModel: env('TEXT_MODEL', 'deepseek/deepseek-v4.1-flash-1017'),
  reasoning: env('LLM_REASONING', 'off'),
  // 知乎 OAuth (optional login, 2026-12-05). The app key is a secret: CloudBase console only. The redirect uri must equal
  // the callback registered on the hackathon project page, character for character (the AiWorks page URL).
  oauthAppId: env('ZHIHU_OAUTH_APP_ID'),
  oauthAppKey: env('ZHIHU_OAUTH_APP_KEY'),
  oauthRedirectUri: env('ZHIHU_OAUTH_REDIRECT_URI'),
}

export const zhihuLive = () => config.zhihuSecret.length > 0
export const llmLive = () => config.llmKey.length > 0
