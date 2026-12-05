import { del, get, set } from 'idb-keyval'
import type { ZhihuUser } from '../../shared/types.ts'

// 知乎登录 (2026-12-05). Optional: the app works the same without it. The server swaps the code for a token, reads the
// public profile once and forgets the token; the profile is kept here on the device, like the 图鉴.

const KEY = 'zhihuUser.v1'

const isUser = (x: unknown): x is ZhihuUser =>
  !!x && typeof x === 'object' && typeof (x as ZhihuUser).id === 'string' && !!(x as ZhihuUser).id
  && typeof (x as ZhihuUser).name === 'string' && !!(x as ZhihuUser).name

export async function loadUser(): Promise<ZhihuUser | null> {
  try {
    const u: unknown = await get(KEY)
    return isUser(u) ? u : null
  } catch {
    return null // IndexedDB blocked: signed out for this visit
  }
}

export async function saveUser(user: ZhihuUser) {
  try {
    await set(KEY, user)
  } catch {
    /* kept in memory for this visit */
  }
}

export async function clearUser() {
  try {
    await del(KEY)
  } catch {
    /* nothing stored */
  }
}

/**
 * Zhihu sent the browser back here with ?authorization_code=… (older docs: ?code=…). Take it off the address bar
 * right away, so a reload, the back button or a copied link never replays it.
 */
let taken = false
export function takeCallbackCode(): string | null {
  if (taken) return null // StrictMode runs the effect twice; the code is single-use
  taken = true
  const url = new URL(window.location.href)
  const code = url.searchParams.get('authorization_code') || url.searchParams.get('code')
  if (!code) return null
  url.searchParams.delete('authorization_code')
  url.searchParams.delete('code')
  try {
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  } catch {
    /* some in-app browsers refuse; the code is single-use anyway */
  }
  return code
}
