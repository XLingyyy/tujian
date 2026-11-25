import { useEffect, useRef } from 'react'
import { rarity, type SavedCard } from '../store.ts'
import { dateOf, Flap, Laurel, pad3, Postmark, Sprig, WaxSeal } from './Art.tsx'
import { StoryCard } from './StoryCard.tsx'

const AUTO_FLIP_MS = 3200
const SEAL_LANDS_MS = 950 // the 已收录 stamp hits the paper (styles.css: .landing .seal)

/**
 * The letter arrives sealed (its glow already tells the rarity, like a pack opening); a tap, or a short wait, opens it.
 * The envelope is a real button (Enter / Space, 复核 R16). The face-down card is inert until it is turned over, so Tab
 * cannot land on its 原文 link while it cannot be seen; once open, focus follows from the envelope to the letter.
 */
export function CardReveal({ card, flipped, unsaved, onFlip }: { card: SavedCard; flipped: boolean; unsaved?: boolean; onFlip: () => void }) {
  const r = rarity(card.story.votes)
  const front = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const hadFocus = useRef(false)

  useEffect(() => {
    if (flipped) {
      // Android only; iOS ignores it. Timed to the stamp, the moment the card is really "yours".
      const t = setTimeout(() => navigator.vibrate?.(r.key === 'gold' ? [16, 70, 16, 70, 34] : 14), SEAL_LANDS_MS)
      return () => clearTimeout(t)
    }
    const t = setTimeout(onFlip, AUTO_FLIP_MS)
    return () => clearTimeout(t)
  }, [flipped]) // eslint-disable-line react-hooks/exhaustive-deps

  // React 18 has no `inert` prop: set the attribute. Focus moves only if it was on the envelope (no jump otherwise).
  useEffect(() => {
    const el = front.current
    if (!el) return
    if (flipped) {
      el.removeAttribute('inert')
      if (hadFocus.current) el.focus({ preventScroll: true })
    } else el.setAttribute('inert', '')
  }, [flipped])

  const no = `No.${pad3(card.no)}`
  return (
    <div className={`reveal fx-${r.key} ${flipped ? 'flipped' : ''}`}>
      <div className="reveal-inner">
        <div className="reveal-front" ref={front} tabIndex={-1} aria-hidden={!flipped}>
          <StoryCard no={card.no} date={card.createdAt} label={card.label} photo={card.photo} photos={card.photos} story={card.story} stamp={flipped} unsaved={unsaved} match={card.match} />
        </div>
        <div className="reveal-back" aria-hidden={flipped}>
          <Sprig className="env-sprig" />
          <div className="env-head">
            <img src={`${import.meta.env.BASE_URL}kanshan/ball.webp`} width={84} height={84} alt="" draggable={false} />
            <p className="back-title">万物图鉴</p>
            <p className="back-no">
              <Laurel half="left" />
              <span>{no}</span>
              <Laurel half="right" />
            </p>
          </div>
          <Flap className="env-flap" />
          <Postmark className="env-postmark" lines={[no, dateOf(card.createdAt), r.key === 'gold' ? '首日封' : '万物图鉴']} />
          <WaxSeal className="env-seal" />
          <p className="back-hint">轻点翻开</p>
          {flipped ? null : (
            <button
              ref={opener}
              type="button"
              className="reveal-open"
              aria-label="翻开卡片"
              onClick={() => {
                hadFocus.current = document.activeElement === opener.current
                onFlip()
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
