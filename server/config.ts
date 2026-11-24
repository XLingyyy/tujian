try {
  process.loadEnvFile() // Node >= 20.12 / 21.7; reads ./.env if present
} catch {
  /* no .env: rely on real environment variables */
}

const env = (k: string, d = '') => (process.env[k] ?? d).trim()

export const config = {
  port: Number(env('PORT', '8787')),
  zhihuSecret: env('ZHIHU_ACCESS_SECRET'),
  llmBaseUrl: env('LLM_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
  llmKey: env('LLM_API_KEY'),
  // 2026-11-18 benchmark (app/AGENTS.md 模型对比): seed 88/90 at 1.9s; deepseek 26/27 picks at 2.5s, pinned snapshot
  visionModel: env('VISION_MODEL', 'bytedance-seed/seed-2.0-mini'),
  textModel: env('TEXT_MODEL', 'deepseek/deepseek-v4.1-flash-1017'),
  reasoning: env('LLM_REASONING', 'off'),
}

export const zhihuLive = () => config.zhihuSecret.length > 0
export const llmLive = () => config.llmKey.length > 0
