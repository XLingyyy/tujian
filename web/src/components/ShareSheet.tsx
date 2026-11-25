import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SavedCard } from '../store.ts'

type Made = { url: string; file: File }

/** Drawing normally takes well under a second; past this, say it failed and offer to try again (复核 R11). */
const DRAW_BUDGET_MS = 15_000

/**
 * One letter as a picture to pass on (知乎想法, 朋友圈, a chat). The system share sheet where the browser has one;
 * 保存图片 otherwise; and long-press on the picture, which is what works inside WeChat / the Zhihu app.
 *
 * A real modal (复核 R12): rendered at the top level, everything underneath is inert while it is open (no Tab, no
 * clicks, hidden from screen readers), focus moves in and goes back to where it came from on close. `card` is drawn
 * as it was when this opened; the caller pauses its own shortcuts meanwhile.
 */
/** `returnTo`: the button that opened this (focus goes back there; a mouse click does not focus a button in Safari). */
export function ShareSheet({ card, onClose, returnTo }: { card: SavedCard; onClose: () => void; returnTo?: React.RefObject<HTMLElement> }) {
  const [made, setMade] = useState<Made | 'drawing' | 'failed'>('drawing')
  const [why, setWhy] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [snap] = useState(card) // what is drawn does not change under the sheet
  const closeBtn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), DRAW_BUDGET_MS)
    let closed = false
    let url = ''
    setMade('drawing')
    setWhy('')
    import('../share.ts') // drawing code + QR library: only fetched when someone shares
      .then((m) => {
        ctrl.signal.throwIfAborted()
        return m.renderShareImage(snap, ctrl.signal)
      })
      .then((blob) => {
        if (closed || ctrl.signal.aborted) return
        url = URL.createObjectURL(blob)
        setMade({ url, file: new File([blob], `万物图鉴-No.${String(snap.no).padStart(3, '0')}.jpg`, { type: 'image/jpeg' }) })
      })
      .catch((e: unknown) => {
        if (closed) return
        setWhy(e instanceof Error && e.message === 'photo' ? '照片读不出来，' : '')
        setMade('failed') // includes taking longer than DRAW_BUDGET_MS
      })
      .finally(() => clearTimeout(timer))
    return () => {
      closed = true
      clearTimeout(timer)
      ctrl.abort() // closing stops the drawing too, not just its result
      if (url) URL.revokeObjectURL(url)
    }
  }, [attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  // the page underneath is out of reach while this is open; focus comes back to the button that opened it
  useEffect(() => {
    const back = returnTo?.current ?? (document.activeElement as HTMLElement | null)
    const root = document.getElementById('root')
    const wasInert = root?.hasAttribute('inert')
    root?.setAttribute('inert', '')
    closeBtn.current?.focus({ preventScroll: true })
    return () => {
      if (!wasInert) root?.removeAttribute('inert')
      if (back?.isConnected) back.focus({ preventScroll: true })
    }
  }, [])

  // Esc closes this first (captured before the card sheet underneath hears it)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const ready = typeof made === 'object' ? made : null
  const canShare = !!ready && typeof navigator.canShare === 'function' && navigator.canShare({ files: [ready.file] })

  return createPortal(
    <div className="share" role="dialog" aria-modal="true" aria-labelledby="share-title" onClick={onClose}>
      <div className="share-inner" onClick={(e) => e.stopPropagation()}>
        <p className="share-title" id="share-title">
          把这封信分享出去
        </p>
        <div className="share-frame">
          {ready ? (
            <img className="share-img" src={ready.url} alt={`${snap.label}：一位陌生人的来信`} />
          ) : (
            <p className="muted" role="status">
              {made === 'failed' ? `${why}没画出来。` : '看山在誊写……'}
            </p>
          )}
        </div>
        {ready ? <p className="muted small share-hint">长按图片可以保存或转发</p> : null}
        <div className="share-actions">
          {made === 'failed' ? (
            <button className="btn primary" onClick={() => setAttempt((n) => n + 1)}>
              再画一次
            </button>
          ) : null}
          {canShare ? (
            <button
              className="btn primary"
              onClick={() =>
                void navigator.share({ files: [ready!.file], title: '万物图鉴', text: `${snap.label}：一位陌生人的来信` }).catch(() => {})
              }
            >
              分享
            </button>
          ) : null}
          {ready ? (
            <a className="btn outline" href={ready.url} download={ready.file.name}>
              保存图片
            </a>
          ) : null}
          <button ref={closeBtn} className="btn ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
