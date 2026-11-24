import { serve } from '@hono/node-server'
import { app } from './app.ts'
import { config, llmLive, zhihuLive } from './config.ts'

// HOST is set to 0.0.0.0 in the container (Dockerfile); locally we keep Node's default.
serve({ fetch: app.fetch, port: config.port, hostname: process.env.HOST || undefined }, (info) => {
  console.log(`[server] ${info.address}:${info.port}  zhihu=${zhihuLive() ? 'live' : 'mock'} llm=${llmLive() ? `live(${config.visionModel})` : 'mock'}`)
  if (config.requireLive && (!zhihuLive() || !llmLive())) console.warn('[server] Live dependencies missing, lookup unavailable')
})
