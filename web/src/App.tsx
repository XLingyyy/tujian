import { useEffect, useRef, useState } from 'react'
import type { Health } from '../../shared/types.ts'
import { api } from './api.ts'
import { Icon, Sprig, Waves } from './components/Art.tsx'
import { CardSheet } from './components/CardSheet.tsx'
import { Collection } from './components/Collection.tsx'
import { ScanFlow } from './components/ScanFlow.tsx'
import { commitCards, loadCards, nextNo, type SavedCard } from './store.ts'

type Tab = 'scan' | 'book'
type Change = (stored: SavedCard[]) => SavedCard[]

export default function App() {
  const [tab, setTab] = useState<Tab>('scan')
  const [cards, setCards] = useState<SavedCard[]>([])
  const [health, setHealth] = useState<Health | null>(null)
  const [openId, setOpenId] = useState<string | null>(null) // the card shown full size (from the album or the home page)
  const latest = useRef<SavedCard[]>([]) // memory copy for when IndexedDB is unavailable
  const pending = useRef<Change[]>([]) // changes IndexedDB has not taken yet; replayed on every commit until one lands

  useEffect(() => {
    void loadCards().then((c) => {
      latest.current = c
      setCards(c)
    })
    void api.health().then(setHealth)
  }, [])

  /**
   * Apply a change to the stored 图鉴 (other tabs' cards included) and show the result. A change that fails
   * to store stays pending and goes in again, in order, with the next commit, so a card kept only in memory
   * is not dropped when storage works again (review 2026-11-19 #8). Changes are idempotent: one may be
   * replayed onto a copy that already has it.
   */
  const commit = async (change: Change) => {
    pending.current.push(change)
    let sent: Change[] = []
    const stored = await commitCards((cs) => {
      sent = [...pending.current]
      return sent.reduce((acc, f) => f(acc), cs)
    })
    if (stored) {
      pending.current = pending.current.filter((f) => !sent.includes(f))
      latest.current = stored
    } else latest.current = change(latest.current) // earlier pending changes are already in memory
    setCards(latest.current)
  }

  /** Numbers the card at commit time and returns it as saved. */
  const save = async (draft: Omit<SavedCard, 'no'>): Promise<SavedCard> => {
    let saved = { ...draft, no: 0 } as SavedCard
    await commit((stored) => {
      const had = stored.find((c) => c.id === draft.id) // replayed: keep its number
      saved = { ...draft, no: had?.no ?? nextNo(stored) }
      return [...stored.filter((c) => c.id !== draft.id), saved]
    })
    return saved
  }

  return (
    <div className="app">
      <header className="top">
        <Sprig className="top-sprig" />
        <Waves className="top-waves" rows={5} width={56} />
        <h1>万物图鉴</h1>
        <p className="top-sub">每样东西，都有人记得</p>
      </header>
      <main>
        {/* kept mounted while the 图鉴 tab is open: a scan in flight finishes and is still there on return */}
        <div className="scan-wrap" hidden={tab !== 'scan'}>
          <ScanFlow
            cards={cards}
            health={health}
            onSave={save}
            onUpdate={(c) => void commit((stored) => stored.map((x) => (x.id === c.id ? { ...c, no: x.no } : x)))}
            onOpen={setOpenId}
            onAll={() => setTab('book')}
          />
        </div>
        {tab === 'book' ? <Collection cards={cards} onOpen={setOpenId} /> : null}
      </main>
      <nav className="tabs">
        <button className={tab === 'scan' ? 'on' : ''} onClick={() => setTab('scan')}>
          <Icon name="camera" />
          拍一拍
        </button>
        <button className={tab === 'book' ? 'on' : ''} onClick={() => setTab('book')}>
          <Icon name="book" />
          图鉴
          {cards.length ? <b>{cards.length}</b> : null}
        </button>
      </nav>
      {openId ? <CardSheet cards={cards} id={openId} onNav={setOpenId} onClose={() => setOpenId(null)} /> : null}
    </div>
  )
}
