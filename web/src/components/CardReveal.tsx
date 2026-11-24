import { useEffect } from 'react'
import { rarity, type SavedCard } from '../store.ts'
import { dateOf, Flap, Laurel, pad3, Postmark, Sprig, WaxSeal } from './Art.tsx'
import { StoryCard } from './StoryCard.tsx'

const AUTO_FLIP_MS = 3200
const SEAL_LANDS_MS = 950 // the 已收录 stamp hits the paper (styles.css: .landing .seal)

/** The letter arrives sealed (its glow already tells the rarity, like a pack opening); a tap, or a short wait, opens it. */
export function CardReveal({ card, flipped, unsaved, onFlip }: { card: SavedCard; flipped: boolean; unsaved?: boolean; onFlip: () => void }) {
  const r = rarity(card.story.votes)
  useEffect(() => {
    if (flipped) {
      // Android only; iOS ignores it. Timed to the stamp, the moment the card is really "yours".
      const t = setTimeout(() => navigator.vibrate?.(r.key === 'gold' ? [16, 70, 16, 70, 34] : 14), SEAL_LANDS_MS)
      return () => clearTimeout(t)
    }
    const t = setTimeout(onFlip, AUTO_FLIP_MS)
    return () => clearTimeout(t)
  }, [flipped]) // eslint-disable-line react-hooks/exhaustive-deps

  const no = `No.${pad3(card.no)}`
  return (
    <div
      className={`reveal fx-${r.key} ${flipped ? 'flipped' : ''}`}
      onClick={flipped ? undefined : onFlip}
      role={flipped ? undefined : 'button'}
      aria-label={flipped ? undefined : '翻开卡片'}
    >
      <div className="reveal-inner">
        <div className="reveal-front" aria-hidden={!flipped}>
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
        </div>
      </div>
    </div>
  )
}
