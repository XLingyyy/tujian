import { rarity, type SavedCard } from '../store.ts'
import { dateOf, Flap, Icon, pad3, Stamp, Waves } from './Art.tsx'

/** Home page, once there is something in the 图鉴: the last few letters, each opens its card. */
export function Recent({ cards, onOpen, onAll }: { cards: SavedCard[]; onOpen: (id: string) => void; onAll: () => void }) {
  const last = cards.slice(-3).reverse()
  return (
    <section className="recent">
      <Flap className="recent-flap" folds={false} />
      <div className="recent-head">
        <h2>
          <Icon name="envelope" />
          最近收集的来信
        </h2>
        {cards.length > last.length ? (
          <button className="link-btn" onClick={onAll}>
            共 {cards.length} 封 <Icon name="right" />
          </button>
        ) : null}
      </div>
      {last.map((c) => {
        const r = rarity(c.story.votes)
        return (
          <button key={c.id} className={`letter letter-${r.key}`} onClick={() => onOpen(c.id)}>
            <img src={c.photo} alt="" />
            <span className="letter-text">
              <b>{c.label}</b>
              <span>No.{pad3(c.no)}</span>
              <span>采集于 {dateOf(c.createdAt)}</span>
            </span>
            <Waves className="letter-waves" rows={3} width={40} />
            <Stamp r={r} votes={c.story.votes} size="md" className="letter-stamp" />
          </button>
        )
      })}
    </section>
  )
}
