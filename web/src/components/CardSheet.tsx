import { useEffect, useRef, useState } from 'react'
import { shownLine, type SavedCard } from '../store.ts'
import { Icon } from './Art.tsx'
import { ShareSheet } from './ShareSheet.tsx'
import { StoryCard, UnsavedNote } from './StoryCard.tsx'

/**
 * One card, full size, with what was said around it. Swipe sideways (or the arrows, or ←/→) for the next card
 * in the album's order (newest first); 收起 / Esc closes.
 */
interface Props {
  cards: SavedCard[]
  id: string
  unsaved: Set<string>
  onFlush: () => Promise<boolean>
  onNav: (id: string) => void
  onClose: () => void
}

export function CardSheet({ cards, id, unsaved, onFlush, onNav, onClose }: Props) {
  const list = [...cards].reverse()
  const i = list.findIndex((c) => c.id === id)
  const card = list[i]
  const prev = list[i - 1]
  const next = list[i + 1]
  const touch = useRef<{ x: number; y: number } | null>(null)
  const [sharing, setSharing] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const shareBtn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const keep = document.body.style.overflow
    document.body.style.overflow = 'hidden' // the page underneath stays put
    return () => {
      document.body.style.overflow = keep
    }
  }, [])
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [id])
  // The neighbours change when a scan in the background adds a card while this one is open (review 2026-11-24 B16):
  // the key handler reads them from a ref instead of the render it was registered in.
  const keys = useRef({ prev, next, onNav, onClose, sharing })
  keys.current = { prev, next, onNav, onClose, sharing }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current
      // the share sheet on top owns the keyboard: ←/→ here would swap the card it is drawing (复核 R12)
      if (k.sharing || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      if (e.key === 'Escape') k.onClose()
      if (e.key === 'ArrowLeft' && k.prev) k.onNav(k.prev.id)
      if (e.key === 'ArrowRight' && k.next) k.onNav(k.next.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!card) return null
  const talked = card.talk?.some((t) => t.by === 'user')

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={card.label}>
      <div className="sheet-bar">
        <button className="bar-btn" onClick={onClose}>
          <Icon name="close" />
          收起
        </button>
        <button ref={shareBtn} className="bar-btn" onClick={() => setSharing(true)}>
          <Icon name="envelope" />
          分享
        </button>
        <span className="sheet-pos">
          {i + 1} / {list.length}
        </span>
        <span className="sheet-nav">
          <button className="bar-btn" disabled={!prev} aria-label="上一张" onClick={() => prev && onNav(prev.id)}>
            <Icon name="left" />
          </button>
          <button className="bar-btn" disabled={!next} aria-label="下一张" onClick={() => next && onNav(next.id)}>
            <Icon name="right" />
          </button>
        </span>
      </div>
      <div
        ref={scroller}
        className="sheet-scroll"
        onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
        onTouchEnd={(e) => {
          const t0 = touch.current
          touch.current = null
          if (!t0) return
          const dx = e.changedTouches[0].clientX - t0.x
          const dy = e.changedTouches[0].clientY - t0.y
          if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.6) return // a scroll, not a swipe
          if (dx < 0 && next) onNav(next.id)
          if (dx > 0 && prev) onNav(prev.id)
        }}
      >
        <div className="sheet-inner" key={card.id}>
          <StoryCard
            no={card.no}
            date={card.createdAt}
            label={card.label}
            photo={card.photo}
            photos={card.photos}
            story={card.story}
            unsaved={unsaved.has(card.id)}
            match={card.match}
          />
          {unsaved.has(card.id) ? <UnsavedNote onFlush={onFlush} /> : null}
          <div className="backside">
            {card.remark ? (
              <section>
                <h3>看山第一眼</h3>
                <p>{card.remark}</p>
              </section>
            ) : null}
            {card.take ? (
              <section>
                <h3>看山说这首歌</h3>
                <p>{shownLine(card.take, card.label)}</p>
              </section>
            ) : null}
            {card.userNote ? (
              <section>
                <h3>你当时说</h3>
                <p className="mine">{card.userNote}</p>
              </section>
            ) : null}
            <section>
              <h3>看山读完说</h3>
              <p>{card.note}</p>
            </section>
            {talked ? (
              <section>
                <h3>后来你们聊了</h3>
                <div className="chat chat-past">
                  {card.talk!.map((t, k) => (
                    <p key={k} className={`line ${t.by}`}>
                      {t.by === 'kanshan' && k === 0 ? shownLine(t.text, card.label) : t.text}
                    </p>
                  ))}
                </div>
              </section>
            ) : card.answer ? (
              <section>
                <h3>你的{card.label}</h3>
                <p className="mine">{card.answer}</p>
                {card.reply ? <p className="muted">看山：{card.reply}</p> : null}
              </section>
            ) : null}
          </div>
          <button className="btn outline" onClick={onClose}>
            收起
          </button>
        </div>
      </div>
      {sharing ? <ShareSheet card={card} onClose={() => setSharing(false)} returnTo={shareBtn} /> : null}
    </div>
  )
}
