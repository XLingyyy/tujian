import { rarity, thingsCount, type SavedCard } from '../store.ts'
import { Kanshan } from './Kanshan.tsx'
import { pad3, Stamp } from './Art.tsx'

/** The 图鉴 as a stamp album: newest first, gold ones catch the eye. */
interface Props {
  cards: SavedCard[]
  loaded: 'loading' | 'ok' | 'failed' // could the stored 图鉴 be read (复核 R06)
  onReload: () => void
  onOpen: (id: string) => void
}

export function Collection({ cards, loaded, onReload, onOpen }: Props) {
  // not read yet / could not be read: never say "empty" then; cards from this session (in memory) still show below
  const failedNote =
    loaded === 'failed' ? (
      <div className="unsaved-note" role="status">
        <p>{cards.length ? '图鉴暂时没读全：下面只是这次新收的，之前的卡还在这台设备上。' : '之前收的卡还在这台设备上，只是这次没读到。'}</p>
        <button className="btn ghost small" onClick={onReload}>
          再读一次
        </button>
      </div>
    ) : null
  if (!cards.length && loaded !== 'ok') {
    return (
      <section className="collection empty">
        {loaded === 'loading' ? <Kanshan mood="idle" say="在翻图鉴……" /> : <Kanshan mood="sleepy" say="图鉴暂时没读出来。" />}
        {failedNote}
      </section>
    )
  }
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
      {failedNote}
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
