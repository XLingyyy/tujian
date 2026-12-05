import type { ZhihuUser } from '../shared/types.ts'
import { config } from './config.ts'
import { ApiError } from './errors.ts'
import { fetchJson, type RequestTime } from './util.ts'

// 知乎 OAuth (hackathon app, 2026-12-05). The page sends the user to Zhihu's authorize page; Zhihu redirects back to
// the registered page (the AiWorks site) with ?authorization_code=…; the page posts that code here. We swap it for an
// access token with the app key, read the user's public profile once and return only that. The token is never stored,
// logged or sent to the browser: the app keeps no session, the profile lives on the user's device like the 图鉴.
// Protocol (Zhihu open platform docs, ../research/zhihu_research.md): the callback carries `authorization_code` (sent here as form field `code`),
// no `state` comes back, and a body `code: 20000` means success.

const OPENAPI = 'https://openapi.zhihu.com'
const ATTEMPT_MS = 8000

export const oauthLive = () => !!(config.oauthAppId && config.oauthAppKey && config.oauthRedirectUri)

/** Where the login button sends the browser. Public: app id and redirect uri are not secrets. */
export const authorizeUrl = () =>
  `${OPENAPI}/authorize?${new URLSearchParams({ redirect_uri: config.oauthRedirectUri, app_id: config.oauthAppId, response_type: 'code' })}`

const loginFailed = () => new ApiError('login_failed')
/** Fields may come at the top level or wrapped in `data` (Zhihu's business envelope); accept either. */
const fields = (body: unknown): Record<string, unknown> => {
  if (!body || typeof body !== 'object') return {}
  const data = (body as { data?: unknown }).data
  return data && typeof data === 'object' && !Array.isArray(data) ? { ...data, ...body } : body as Record<string, unknown>
}
const text = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '')

export async function login(code: string, time: RequestTime): Promise<ZhihuUser> {
  if (!oauthLive()) throw new ApiError('service_unavailable', undefined, '知乎登录暂时不可用')
  const form = new URLSearchParams({
    app_id: config.oauthAppId,
    app_key: config.oauthAppKey,
    grant_type: 'authorization_code',
    redirect_uri: config.oauthRedirectUri,
    code,
  })
  const token = await fetchJson<unknown>(`${OPENAPI}/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  }, time, ATTEMPT_MS, () => {})
  const accessToken = fields(token.body).access_token
  if (typeof accessToken !== 'string' || !accessToken) {
    console.warn(`[auth] token exchange refused: HTTP ${token.res.status}`) // status only: the body may echo the code
    throw loginFailed()
  }
  // uid can exceed 2^53, so it is not read from parsed JSON; hash_id is the string id we keep.
  const profile = await fetchJson<unknown>(`${OPENAPI}/user`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  }, time, ATTEMPT_MS, () => {})
  const user = fields(profile.body)
  const id = text(user.hash_id, 64)
  const name = text(user.fullname, 40)
  if (!profile.res.ok || !id || !name) {
    console.warn(`[auth] profile refused: HTTP ${profile.res.status}`)
    throw loginFailed()
  }
  const avatar = text(user.avatar_path, 300)
  console.log('[auth] login ok')
  return { id, name, avatar: /^https:\/\//.test(avatar) ? avatar : '', headline: text(user.headline, 60) }
}
