/**
 * A random v4 UUID. `crypto.randomUUID` only exists in secure contexts (HTTPS / localhost) and newer browsers:
 * a phone opening the dev server over LAN http, or an old in-app WebView, would otherwise fail to make a card
 * (review 2026-11-24 B12). `getRandomValues` works in both.
 */
export function uid(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (typeof c?.randomUUID === 'function') return c.randomUUID()
  const b = new Uint8Array(16)
  if (typeof c?.getRandomValues === 'function') c.getRandomValues(b)
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
