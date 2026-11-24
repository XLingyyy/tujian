import { rarity, thingsCount, type SavedCard } from '../store.ts'
import { Kanshan } from './Kanshan.tsx'
import { pad3, Stamp } from './Art.tsx'

/** The 图鉴 as a stamp album: newest first, gold ones catch the eye. */
export function Collection({ cards, onOpen }: { cards: SavedCard[]; onOpen: (id: string) => void }) {
  if (!cards.length) {
    return (
      <section className="collection empty">
        <Kanshan mood="sleepy" say="图鉴还是空的。去拍一样东西吧。" />
        <div className="grid ghost-grid" aria-hidden="true">
          {[...Array(6).keys()].map((i) => (
            <span key={i} className="tile tile-ghost" />
          ))}
        </div>
      </section>
    )
  }

  const gold = cards.filter((c) => rarity(c.story.votes).key === 'gold').length
  return (
    <section className="collection">
      <p className="count">
        已收集 <b>{thingsCount(cards)}</b> 件东西，<b>{cards.length}</b> 个陌生人的故事
        {gold ? (
          <>
            ，其中 <b className="gold">{gold}</b> 段在你之前还没人点过赞
          </>
        ) : null}
      </p>
      <div className="grid">
        {[...cards].reverse().map((c) => {
          const r = rarity(c.story.votes)
          return (
            <button key={c.id} className={`tile tile-${r.key}`} onClick={() => onOpen(c.id)}>
              <span className="tile-photo">
                <img src={c.photo} alt="" />
              </span>
              <Stamp r={r} votes={c.story.votes} size="sm" className="tile-stamp" />
              <span className="tile-label">{c.label}</span>
              <span className="tile-no">No.{pad3(c.no)}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
