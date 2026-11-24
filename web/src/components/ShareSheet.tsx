import { useEffect, useState } from 'react'
import type { SavedCard } from '../store.ts'

type Made = { url: string; file: File }

/**
 * One letter as a picture to pass on (知乎想法, 朋友圈, a chat). The system share sheet where the browser has one;
 * 保存图片 otherwise; and long-press on the picture, which is what works inside WeChat / the Zhihu app.
 */
export function ShareSheet({ card, onClose }: { card: SavedCard; onClose: () => void }) {
  const [made, setMade] = useState<Made | 'drawing' | 'failed'>('drawing')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    let url = ''
    setMade('drawing')
    import('../share.ts') // drawing code + QR library: only fetched when someone shares
      .then((m) => m.renderShareImage(card))
      .then((blob) => {
        if (!live) return
        url = URL.createObjectURL(blob)
        setMade({ url, file: new File([blob], `万物图鉴-No.${String(card.no).padStart(3, '0')}.jpg`, { type: 'image/jpeg' }) })
      })
      .catch(() => live && setMade('failed'))
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [card.id, card.no, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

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

  return (
    <div className="share" role="dialog" aria-modal="true" aria-label="分享这封信" onClick={onClose}>
      <div className="share-inner" onClick={(e) => e.stopPropagation()}>
        <p className="share-title">把这封信分享出去</p>
        <div className="share-frame">
          {ready ? (
            <img className="share-img" src={ready.url} alt={`${card.label}：一位陌生人的来信`} />
          ) : (
            <p className="muted">{made === 'failed' ? '没画出来。' : '看山在誊写……'}</p>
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
                void navigator.share({ files: [ready!.file], title: '万物图鉴', text: `${card.label}：一位陌生人的来信` }).catch(() => {})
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
          <button className="btn ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
