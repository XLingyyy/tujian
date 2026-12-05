import { useEffect, useRef, useState } from 'react'
import type { Health } from '../../shared/types.ts'
import { api, failureOf, ready } from './api.ts'
import { clearUser, loadUser, saveUser, takeCallbackCode } from './auth.ts'
import { Account, type AuthState } from './components/Account.tsx'
import { Icon, Sprig, Waves } from './components/Art.tsx'
import { CardSheet } from './components/CardSheet.tsx'
import { Collection } from './components/Collection.tsx'
import { ScanFlow } from './components/ScanFlow.tsx'
import { commitCards, loadCards, nextNo, type SavedCard } from './store.ts'

type Tab = 'scan' | 'book'
type Change = (stored: SavedCard[]) => SavedCard[]
/** A change not stored yet, and the card it touches (so the card can say it is not saved). */
type Pending = { change: Change; id: string }

export default function App() {
  const [tab, setTab] = useState<Tab>('scan')
  const [cards, setCards] = useState<SavedCard[]>([])
  const [health, setHealth] = useState<Health | null>(null)
  const [openId, setOpenId] = useState<string | null>(null) // the card shown full size (from the album or the home page)
  const latest = useRef<SavedCard[]>([]) // memory copy for when IndexedDB is unavailable
  const pending = useRef<Pending[]>([]) // changes IndexedDB has not taken yet; replayed on every commit until one lands
  const [unsaved, setUnsaved] = useState<Set<string>>(new Set()) // cards shown but only in memory: a reload loses them
  // reading the 图鉴 can fail (IndexedDB blocked / transient): that is not an empty 图鉴 (复核 R06)
  const [loaded, setLoaded] = useState<'loading' | 'ok' | 'failed'>('loading')
  const commits = useRef(0) // bumped whenever a commit lands: a read that started earlier is older than what we hold
  const [auth, setAuth] = useState<AuthState>({ kind: 'out' })

  /** Wake the API (cold start) and learn its mode; a scan awaits the same attempt. */
  const ensureReady = async () => {
    const h = await ready()
    if (h) setHealth(h)
    return h
  }

  /**
   * Read the stored 图鉴. Cards kept only in memory meanwhile are pending changes and go on top of what was read;
   * a read that a landed commit has overtaken is dropped (the commit's result is newer). Nothing is ever cleared.
   */
  const load = async () => {
    setLoaded((s) => (s === 'ok' ? s : 'loading'))
    const since = commits.current
    const stored = await loadCards()
    if (commits.current !== since) return setLoaded('ok')
    if (!stored) return setLoaded('failed')
    latest.current = pending.current.reduce((acc, p) => p.change(acc), stored)
    setCards(latest.current)
    setLoaded('ok')
  }

  /** Back from Zhihu's authorize page with a code: swap it once; otherwise show whoever signed in on this device. */
  const signIn = async () => {
    const code = takeCallbackCode()
    if (!code) {
      const user = await loadUser()
      if (user) setAuth((a) => (a.kind === 'out' ? { kind: 'in', user } : a))
      return
    }
    setAuth({ kind: 'busy' })
    await ensureReady() // the instance may be cold; the login call itself does not retry
    try {
      const { user } = await api.login(code)
      await saveUser(user)
      setAuth({ kind: 'in', user })
    } catch (e) {
      const f = failureOf(e, '知乎登录没成功，再试一次')
      setAuth({ kind: 'failed', message: f.code === 'login_failed' ? '知乎登录没成功' : f.message })
    }
  }
  const signOut = () => {
    void clearUser()
    setAuth({ kind: 'out' })
  }

  useEffect(() => {
    void load()
    void signIn()
    void ensureReady()
    // back from the background after a while: the instance may have gone cold, wake it before the next scan
    const onVisible = () => document.visibilityState === 'visible' && void ensureReady()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Apply a change to the stored 图鉴 (other tabs' cards included) and show the result. A change that fails
   * to store stays pending and goes in again, in order, with the next commit, so a card kept only in memory
   * is not dropped when storage works again (review 2026-11-19 #8). Changes are idempotent: one may be
   * replayed onto a copy that already has it.
   */
  const commit = async (change?: Pending) => {
    if (change) pending.current.push(change)
    let sent: Pending[] = []
    const stored = await commitCards((cs) => {
      sent = [...pending.current]
      return sent.reduce((acc, p) => p.change(acc), cs)
    })
    if (stored) {
      pending.current = pending.current.filter((p) => !sent.includes(p))
      latest.current = stored
      commits.current++
      setLoaded('ok') // the transaction read the whole stored 图鉴: it is readable again
    } else if (change) latest.current = change.change(latest.current) // earlier pending changes are already in memory
    setCards(latest.current)
    setUnsaved(new Set(pending.current.map((p) => p.id)))
    return !!stored
  }
  /** 「再存一次」: replay what is pending. */
  const flush = () => commit()

  /** Numbers the card at commit time and returns it as saved. */
  const save = async (draft: Omit<SavedCard, 'no'>): Promise<SavedCard> => {
    let saved = { ...draft, no: 0 } as SavedCard
    await commit({
      id: draft.id,
      change: (stored) => {
        const had = stored.find((c) => c.id === draft.id) // replayed: keep its number
        saved = { ...draft, no: had?.no ?? nextNo(stored) }
        return [...stored.filter((c) => c.id !== draft.id), saved]
      },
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
        <Account auth={auth} authorizeUrl={health?.oauth?.authorizeUrl} onLogout={signOut} onDismiss={() => setAuth({ kind: 'out' })} />
      </header>
      <main>
        {/* kept mounted while the 图鉴 tab is open: a scan in flight finishes and is still there on return */}
        <div className="scan-wrap" hidden={tab !== 'scan'}>
          <ScanFlow
            cards={cards}
            health={health}
            ready={ensureReady}
            unsaved={unsaved}
            onFlush={flush}
            onSave={save}
            onUpdate={(c) => void commit({ id: c.id, change: (stored) => stored.map((x) => (x.id === c.id ? { ...c, no: x.no } : x)) })}
            onOpen={setOpenId}
            onAll={() => setTab('book')}
          />
        </div>
        {tab === 'book' ? <Collection cards={cards} loaded={loaded} onReload={() => void load()} onOpen={setOpenId} /> : null}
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
      {openId ? <CardSheet cards={cards} id={openId} unsaved={unsaved} onFlush={flush} onNav={setOpenId} onClose={() => setOpenId(null)} /> : null}
    </div>
  )
}
