import { useEffect, useRef, useState } from 'react'
import type { Candidate, ChatTurn, Health, IdentifyResult, PickResult, Story, StoryMatch } from '../../../shared/types.ts'
import { api, ApiError } from '../api.ts'
import { uid } from '../id.ts'
import { placeholderPhoto, toJpeg } from '../image.ts'
import { memoryFrom, seenFrom, type SavedCard } from '../store.ts'
import { Icon } from './Art.tsx'
import { CardReveal } from './CardReveal.tsx'
import { Chat } from './Chat.tsx'
import { Kanshan, poseFor, type Mood } from './Kanshan.tsx'
import { Peek } from './Peek.tsx'
import { Recent } from './Recent.tsx'
import { MAX_SHOTS, Stager, type Shot } from './Stager.tsx'
import { ShareSheet } from './ShareSheet.tsx'
import { UnsavedNote } from './StoryCard.tsx'

type Phase = 'idle' | 'staging' | 'looking' | 'named' | 'searching' | 'picking' | 'reveal' | 'done' | 'refused' | 'error'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const titlesOf = (cs: Candidate[]) => [...new Set(cs.map((c) => c.title.trim()).filter(Boolean))]
const idOf = (s: Story) => s.url.split('?')[0]

const REFUSE: Record<string, string> = {
  person: '我只收集东西，不收集人哦。换一样东西拍拍？',
  sensitive: '这张好像有个人信息，我就不看了。换一样东西吧。',
  unclear: '没太看清，能再拍一张吗？',
}

interface Props {
  cards: SavedCard[]
  health: Health | null
  ready: () => Promise<Health | null> // wakes the API (cold start); a scan waits for it
  unsaved: Set<string> // cards IndexedDB has not taken yet
  onFlush: () => Promise<boolean> // retry storing them
  onSave: (draft: Omit<SavedCard, 'no'>) => Promise<SavedCard> // numbers the card at commit time
  onUpdate: (card: SavedCard) => void
  onOpen: (id: string) => void // show a saved card full size
  onAll: () => void // go to the 图鉴
}

/** What a scan found, kept so "再找一个人" can look again without re-identifying. */
interface ScanCtx {
  scanId: string
  ident: IdentifyResult
  note: string
  pool: Candidate[] // candidates of the layer the current card came from
  match?: StoryMatch // that layer (tiered search); undefined when the server gave no search plan
  names: string[] // what to search for more of that layer
  used: Set<string> // stories already turned into cards
  authors: Set<string> // their (non-empty) authors: "再找一个人" means another person, not another answer by the same one
}

/** One /api/pick call judges at most this many (the server accepts 20; the prompt was tuned on 16). */
const PICK_BATCH = 16
/** A scan usually takes ~10 s; past this, 刘看山 says it is taking a while (design spec: loading feedback). */
const SLOW_MS = 9000
/** Waking the API is usually instant; past this, say that 看山 is getting ready (cold start can take ~30 s). */
const WAKING_MS = 600
const KANSHAN = `${import.meta.env.BASE_URL}kanshan/`

/** The identification of exactly these photos and this line, so 「再试一次」 after a later step failed does not pay for it again. */
interface IdentMemo {
  shots: Shot[]
  note: string
  id: IdentifyResult
}

export function ScanFlow({ cards, health, ready, unsaved, onFlush, onSave, onUpdate, onOpen, onAll }: Props) {
  const cameraRef = useRef<HTMLInputElement>(null)
  const albumRef = useRef<HTMLInputElement>(null)
  const ctx = useRef<ScanCtx | null>(null)
  const selection = useRef(0) // bumped per photo selection; a stale compression result is dropped
  const identMemo = useRef<IdentMemo | null>(null)
  const prefetched = useRef(false)
  const [processing, setProcessing] = useState(false) // photos are being resized
  const [phase, setPhase] = useState<Phase>('idle')
  const [shots, setShots] = useState<Shot[]>([])
  const [note, setNote] = useState('')
  const [ident, setIdent] = useState<IdentifyResult>()
  const [titles, setTitles] = useState<string[]>([])
  const [chosenTitle, setChosenTitle] = useState('')
  const [found, setFound] = useState(0)
  const [pick, setPick] = useState<PickResult>()
  const [card, setCard] = useState<SavedCard>()
  const [flipped, setFlipped] = useState(false)
  const [error, setError] = useState('')
  // 'scan': can be retried with the same photos; 'photo': the picked file was unreadable; 'final': lookups are off / out of budget
  const [errorFrom, setErrorFrom] = useState<'scan' | 'photo' | 'final'>('scan')
  const [waking, setWaking] = useState(false) // waiting for the API to come up before identifying
  const [notice, setNotice] = useState('')
  const [answer, setAnswer] = useState('')
  const [replying, setReplying] = useState(false)
  const [replyFailed, setReplyFailed] = useState(false)
  const [chatClosed, setChatClosed] = useState(false)
  const [mockHint, setMockHint] = useState('')
  const [retrying, setRetrying] = useState(false)
  const [stepBack, setStepBack] = useState<StoryMatch>()
  const [sharing, setSharing] = useState(false) // searching one step back (生椰拿铁 → 咖啡, a replica → its prototype)

  const mock = health?.llm === 'mock'
  const busy = phase === 'looking' || phase === 'named' || phase === 'searching' || phase === 'picking'
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!busy) return
    const t = setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(t)
  }, [busy])

  // The scan's 刘看山 animations are fetched once photos are picked, not on first load (review 2026-11-24 A09).
  useEffect(() => {
    if (phase !== 'staging' || prefetched.current) return
    prefetched.current = true
    for (const m of ['sway', 'computer']) new Image().src = `${KANSHAN}${m}.webp`
  }, [phase])

  function resetScan() {
    setIdent(undefined)
    setTitles([])
    setChosenTitle('')
    setFound(0)
    setPick(undefined)
    setCard(undefined)
    setFlipped(false)
    setError('')
    setErrorFrom('scan')
    setWaking(false)
    setNotice('')
    setAnswer('')
    setReplyFailed(false)
    setChatClosed(false)
    setRetrying(false)
    setStepBack(undefined)
    ctx.current = null
  }

  async function addFiles(files: File[]) {
    if (busy) return
    const fresh = phase !== 'staging'
    const room = MAX_SHOTS - (fresh ? 0 : shots.length)
    const picked = files.slice(0, room)
    if (!picked.length) return
    // Starting a scan, adding more or 重新选 waits for this; a newer selection makes this one stale.
    const mine = ++selection.current
    setProcessing(true)
    try {
      const made = await Promise.all(picked.map(async (f) => ({ big: await toJpeg(f, 1024, 0.8), thumb: await toJpeg(f, 480, 0.72) })))
      if (mine !== selection.current) return
      if (fresh) {
        resetScan()
        setNote('')
        setShots(made)
      } else setShots((prev) => [...prev, ...made].slice(0, MAX_SHOTS))
      setPhase('staging')
    } catch {
      if (mine !== selection.current) return
      setError('这张图片读不出来，换一张试试')
      setErrorFrom('photo')
      setPhase('error')
    } finally {
      if (mine === selection.current) setProcessing(false)
    }
  }

  function stageMock() {
    const p = placeholderPhoto(mockHint || health?.mockObjects?.[0] || '保温杯')
    resetScan()
    setNote('')
    setShots([{ big: p, thumb: p }])
    setPhase('staging')
  }

  /** Show the chosen title for a beat, then lay the new card face down. */
  async function presentCard(result: PickResult, c: ScanCtx, label: string) {
    const story = result.story!
    // a similar song's story: before asking, 看山 says what he makes of the user's own song
    const take = result.match?.kind === 'similar' ? `还没人讲过《${label}》。${c.ident.take ?? ''}`.trim() : ''
    c.used.add(idOf(story))
    if (story.author) c.authors.add(story.author)
    setChosenTitle(story.title)
    await sleep(1100)
    if (ctx.current !== c) return // the user has moved on to new photos: this result is dropped, not saved
    const draft: Omit<SavedCard, 'no'> = {
      id: uid(),
      createdAt: Date.now(),
      scanId: c.scanId,
      label,
      photo: shots[0].thumb,
      photos: shots.length > 1 ? shots.slice(1).map((s) => s.thumb) : undefined,
      story,
      note: result.note,
      question: result.question,
      remark: c.ident.remark || undefined,
      userNote: c.note || undefined,
      talk: [...(take ? [{ by: 'kanshan' as const, text: take }] : []), { by: 'kanshan', text: result.question, ask: true }],
      memoryNote: c.ident.memo || undefined,
      match: result.match,
      mood: result.mood,
      take: take || undefined,
    }
    const saved = await onSave(draft)
    setPick(result)
    setCard(saved)
    setFlipped(false)
    setAnswer('')
    setReplyFailed(false)
    setChatClosed(false)
    setPhase('reveal')
  }

  async function run() {
    if (!shots.length || processing) return
    resetScan()
    const line = note.trim()
    try {
      setPhase('looking')
      // a cold instance takes a while to answer: wait for it here, with the photos already in hand
      const t = setTimeout(() => setWaking(true), WAKING_MS)
      const h = await ready().finally(() => clearTimeout(t))
      setWaking(false)
      if (!h) throw new ApiError('看山那边暂时连不上。照片还在，等一会儿再试一次', 'unreachable')
      const memo = identMemo.current
      let id: IdentifyResult
      if (memo && memo.shots === shots && memo.note === line) id = memo.id
      else {
        const hint = mockHint || h.mockObjects[0] || '保温杯'
        id = await api.identify(
          shots.map((s) => s.big),
          h.llm === 'mock' ? hint : undefined,
          line,
        )
        // only a usable identification is worth keeping; a refusal or "unclear" should be asked again
        identMemo.current = id.kind === 'object' ? { shots, note: line, id } : null
      }
      setIdent(id)
      if (id.kind !== 'object') return setPhase('refused')

      setPhase('named')
      // Tiered search (the server sent a plan): the exact names first, at most two batches, then at most one step
      // back. A server without a plan gets the old flow: everyday name, then the broader names once.
      const plan = id.searchPlan
      const exact: StoryMatch | undefined = plan ? { kind: 'exact', topic: id.label } : undefined
      const firstNames = plan ? plan.exactNames : id.queryNames
      // search while the user reads 刘看山's first line
      const searching = api.candidates(firstNames, seenFrom(cards))
      searching.catch(() => {}) // a failure during the pause is handled at the await below, not reported as unhandled
      await sleep(1400)
      setPhase('searching')
      const first = await searching
      let incomplete = first.partial // part of the search failed: an empty result is not "nobody wrote about it"
      const c: ScanCtx = { scanId: uid(), ident: id, note: line, pool: [...first.candidates], match: exact, names: firstNames, used: new Set(), authors: new Set() }
      ctx.current = c
      setFound(first.candidates.length)
      setTitles(titlesOf(first.candidates))
      setPhase('picking')
      const judge = (cs: Candidate[], m?: StoryMatch) => api.pick(id.label, id.queryNames, cs, id.scene, id.media, line, m)

      let result: PickResult | null = first.candidates.length || !plan ? await judge(first.candidates, exact) : null
      if (plan) {
        const meta = first.searchMeta
        const tried = meta?.attemptedNames ?? plan.exactNames
        const untried = plan.exactNames.filter((n) => !tried.includes(n))
        if (!result?.story && !incomplete && (meta?.hasUndelivered || untried.length)) {
          // a second batch of the same thing: names not searched yet, or more results than one batch
          setRetrying(true)
          const more = await api.candidates(meta?.hasUndelivered ? [...tried, ...untried] : untried, [...seenFrom(cards), ...c.pool.map((x) => x.id)])
          incomplete ||= more.partial
          if (more.candidates.length) {
            c.pool.push(...more.candidates)
            setFound(more.candidates.length)
            setTitles(titlesOf(more.candidates))
            result = await judge(more.candidates, exact)
          }
        }
        // works never widen, except a song: nobody wrote about it → a similar, better-known song (2026-11-24)
        if (!result?.story && !incomplete && plan.expansion && (!id.media || plan.expansion.kind === 'similar')) {
          // one step back, said out loud: nobody wrote about 生椰拿铁 → stories about 咖啡; a replica → its prototype
          const wider: StoryMatch = { kind: plan.expansion.kind, topic: plan.expansion.name }
          setRetrying(false)
          setStepBack(wider)
          const more = await api.candidates([wider.topic], seenFrom(cards)) // a story judged against the photo may fit its prototype
          incomplete ||= more.partial
          if (more.candidates.length) {
            setFound(more.candidates.length)
            setTitles(titlesOf(more.candidates))
            const r = await judge(more.candidates, wider)
            // a story from the wider layer is only shown with its label; without one it would pass as an exact match
            if (r.story && r.match?.kind === wider.kind) {
              c.pool = [...more.candidates]
              c.match = wider
              c.names = [wider.topic]
              result = r
            }
          }
        }
      } else if (!result?.story && id.queryNames.length > 1) {
        // nothing first-hand under the everyday name: try the broader names once
        setRetrying(true)
        const more = await api.candidates(id.queryNames.slice(1), [...seenFrom(cards), ...first.candidates.map((x) => x.id)])
        incomplete ||= more.partial
        if (more.candidates.length) {
          c.pool.push(...more.candidates)
          setFound(more.candidates.length)
          setTitles(titlesOf(more.candidates))
          result = await judge(more.candidates)
        }
      }
      if (result?.story) return await presentCard(result, c, id.label)
      if (incomplete) throw new ApiError('知乎那边有一部分没搜完，照片还在，再试一次也许就有了', 'partial')
      const fallbackQuestion = id.media ? `你和${id.label}有什么故事吗？` : `你的${id.label}有什么故事吗？`
      const take = id.take ? ` ${id.take}` : ''
      const nobody =
        id.media === 'song'
          ? plan?.expansion?.kind === 'similar'
            ? `还没人讲过《${id.label}》，相似的${plan.expansion.name}也没挑到合适的。${take}`
            : `还没人讲过《${id.label}》。${take}`
          : plan?.expansion && !id.media
            ? `还没人讲过${id.label}，退一步找${plan.expansion.name}也没挑到合适的。`
            : `这次没找到有人讲过${id.label}的亲身经历。`
      setPick({ story: null, note: nobody, question: result?.question || fallbackQuestion, checked: result?.checked ?? 0 })
      setPhase('done')
    } catch (e) {
      setWaking(false)
      setError(e instanceof ApiError ? e.message : '出了点问题，再试一次')
      setErrorFrom(e instanceof ApiError && e.final ? 'final' : 'scan')
      setPhase('error')
    }
  }

  /** Same thing, another stranger: re-read what this scan already fetched, then search a little wider. */
  async function another() {
    const c = ctx.current
    if (!c || !card || processing) return // new photos are coming in: the old card's search must not start
    const { ident: id } = c
    setNotice('')
    setChosenTitle('')
    setRetrying(false)
    setPhase('picking')
    // not a story already carded, nor another answer by a person already carded (anonymous: by URL only)
    const unseen = (cs: Candidate[]) => cs.filter((x) => !c.used.has(x.id) && !(x.author && c.authors.has(x.author)))
    /** Judge in batches the server accepts whole; stop at the first story. */
    const judge = async (cs: Candidate[]) => {
      let r: PickResult | null = null
      for (let i = 0; i < cs.length && !r?.story; i += PICK_BATCH) {
        const batch = cs.slice(i, i + PICK_BATCH)
        setFound(batch.length)
        setTitles(titlesOf(batch))
        r = await api.pick(id.label, id.queryNames, batch, id.scene, id.media, c.note, c.match)
        if (r.story && c.match && r.match?.kind !== c.match.kind) r = null // a wider-layer story must come back labelled
      }
      return r
    }
    try {
      let result = await judge(unseen(c.pool))
      if (!result?.story) {
        setRetrying(true)
        const more = await api.candidates(c.names, [...seenFrom(cards), ...c.pool.map((x) => x.id)])
        c.pool.push(...more.candidates)
        result = await judge(unseen(more.candidates))
        if (!result?.story && more.partial) throw new ApiError('知乎那边有一部分没搜完，等一下再找一次', 'partial')
      }
      if (ctx.current !== c) return
      if (result?.story) return await presentCard(result, c, id.label)
      setNotice(`暂时没找到别人讲过${c.match && c.match.kind !== 'exact' ? c.match.topic : id.label}了。`)
    } catch (e) {
      if (ctx.current !== c) return
      setNotice(e instanceof ApiError ? e.message : '出了点问题，再试一次')
    }
    setRetrying(false)
    setPhase('done') // the previous card stays
  }

  async function sendAnswer() {
    const text = answer.trim()
    if (!card || !text || replying) return
    const talk = card.talk ?? [{ by: 'kanshan', text: card.question, ask: true }]
    const turns: ChatTurn[] = [...talk, { by: 'user', text }]
    setReplying(true)
    setReplyFailed(false)
    setCard({ ...card, talk: turns }) // show the answer right away
    setAnswer('')
    try {
      const others = cards.filter((x) => x.id !== card.id) // this card's own facts travel in `turns` / `note`
      const r = await api.reply(card.label, card.story.excerpt, turns, memoryFrom(others), card.userNote ?? '')
      const updated: SavedCard = {
        ...card,
        talk: [...turns, { by: 'kanshan', text: r.reply }, ...(r.ask ? [{ by: 'kanshan' as const, text: r.ask, ask: true }] : [])],
        answer: card.answer ?? text,
        reply: r.reply,
        memoryNote: r.memoryNote || card.memoryNote,
      }
      setCard(updated)
      onUpdate(updated)
    } catch {
      setCard(card) // the answer is not kept until 看山 has heard it; it goes back into the box
      setAnswer(text)
      setReplyFailed(true)
    } finally {
      setReplying(false)
    }
  }

  const label = ident?.label ?? ''
  const talk = card?.talk ?? []
  const chatOpen = !!card && !chatClosed && !!talk.at(-1)?.ask
  const chatOver = !!card && !chatOpen && !replying

  let mood: Mood = 'hello'
  let say = '拍一样身边的东西，或者传张游戏、听歌的截图。我去知乎找找，有谁也记得它。'
  if (phase === 'staging') [mood, say] = ['hello', shots.length < MAX_SHOTS ? '第一张是主角。还可以再加两张，或者跟我说说它。' : '看清楚了。有什么想跟我说的吗？']
  if (phase === 'looking')
    [mood, say] = ['sway', waking ? '看山正在准备，照片已经放好了……' : slow ? '这张有点难认，再仔细看看……' : shots.length > 1 ? `让我看看这 ${shots.length} 张……` : '让我看看……']
  if (phase === 'named') [mood, say] = ['hello', ident?.remark || `是${label}。`]
  if (phase === 'searching') [mood, say] = ['computer', slow ? '知乎那边有点慢，再等等……' : `去知乎问问，谁记得${label}……`]
  if (phase === 'picking')
    [mood, say] = [
      'computer',
      chosenTitle
        ? '找到了。'
        : stepBack
          ? stepBack.kind === 'prototype'
            ? `${label}没人讲过。它是照着${stepBack.topic}建的，我去找找讲${stepBack.topic}的……`
            : stepBack.kind === 'similar'
              ? `还没人讲过《${label}》。我知道一首相似的：${stepBack.topic}，去找找讲它的……`
              : `还没人讲过${label}。我退一步，找找讲${stepBack.topic}的……`
          : retrying
            ? '这些都不太合适，换个说法再找找……'
            : slow
              ? '还在翻，别急。好故事有时候藏得深。'
              : found
                ? `翻到 ${found} 段，一段段看……`
                : '再找找……',
    ]
  if (phase === 'reveal') [mood, say] = [flipped ? poseFor(pick?.mood, 'hello') : 'hello', flipped ? (pick?.note ?? '') : '找到一个人。翻开看看？']
  if (phase === 'done') [mood, say] = card ? [poseFor(card.mood, 'idle'), notice || pick?.note || card.note] : ['sleepy', pick?.note ?? '']
  if (phase === 'refused') [mood, say] = ['sleepy', REFUSE[ident?.kind ?? 'unclear']]
  if (phase === 'error') [mood, say] = ['sleepy', error]

  const onFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = [...(e.target.files ?? [])]
    e.target.value = ''
    if (fs.length) void addFiles(fs)
  }

  const showCard = !!card && (phase === 'reveal' || phase === 'done')
  // a scan that failed (network, cold start, busy) can go again with the same photos and line (review 2026-11-24 B11)
  const canRetry = phase === 'error' && errorFrom === 'scan' && shots.length > 0

  return (
    <section className="scan" data-phase={phase}>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={onFiles} />
      <input ref={albumRef} type="file" accept="image/*" multiple hidden onChange={onFiles} />

      {phase === 'staging' ? (
        <Stager
          shots={shots}
          note={note}
          onNote={setNote}
          onRemove={(i) => setShots((prev) => (prev.length > 1 ? prev.filter((_, k) => k !== i) : prev))}
          onMain={(i) => setShots((prev) => [prev[i], ...prev.filter((_, k) => k !== i)])}
          processing={processing}
          onAddCamera={() => cameraRef.current?.click()}
          onAddAlbum={() => albumRef.current?.click()}
          onGo={() => void run()}
          onCancel={() => {
            selection.current++ // a photo still being resized must not reopen this page
            setProcessing(false)
            setShots([])
            setPhase('idle')
          }}
        />
      ) : showCard ? (
        <CardReveal
          card={card}
          flipped={flipped}
          unsaved={unsaved.has(card.id)}
          onFlip={() => {
            setFlipped(true)
            setTimeout(() => setPhase((p) => (p === 'reveal' ? 'done' : p)), 900)
          }}
        />
      ) : shots.length && phase !== 'idle' ? (
        <div className={`preview mount ${busy ? 'scanning' : ''}`}>
          <img src={shots[0].thumb} alt="" />
          {shots.length > 1 ? <span className="preview-count">+{shots.length - 1}</span> : null}
          {label && phase !== 'looking' ? <span className="preview-label">{label}</span> : null}
        </div>
      ) : null}

      {showCard && flipped && unsaved.has(card.id) ? <UnsavedNote onFlush={onFlush} /> : null}

      {phase === 'picking' ? <Peek titles={titles} chosen={chosenTitle} /> : null}

      <Kanshan mood={mood} say={say} />

      {phase === 'done' && card ? (
        <Chat
          talk={talk}
          open={chatOpen}
          answer={answer}
          onAnswer={setAnswer}
          replying={replying}
          failed={replyFailed}
          onSend={() => void sendAnswer()}
          onSkip={() => setChatClosed(true)}
        />
      ) : null}

      {!busy && phase !== 'staging' && phase !== 'reveal' && !chatOpen && !replying ? (
        <div className="actions">
          {phase === 'done' && card && chatOver ? (
            <button className="btn soft" onClick={() => setSharing(true)}>
              把这封信分享出去
            </button>
          ) : null}
          {phase === 'done' && card && chatOver && ctx.current ? (
            <button className="btn soft" disabled={processing} onClick={() => void another()}>
              再找一个人讲{label}
            </button>
          ) : null}
          {canRetry ? (
            <>
              <button className="btn primary big" disabled={processing} onClick={() => void run()}>
                用这些照片再试一次
              </button>
              <button className="btn soft" disabled={processing} onClick={() => setPhase('staging')}>
                回到准备页
              </button>
            </>
          ) : null}
          <button className={`btn ${canRetry ? 'outline' : 'primary big'}`} disabled={processing} onClick={() => cameraRef.current?.click()}>
            <Icon name="camera" />
            {processing ? '在收照片……' : phase === 'idle' ? '拍一样东西' : canRetry ? '换一张拍' : '再拍一样'}
          </button>
          <button className="btn outline" disabled={processing} onClick={() => albumRef.current?.click()}>
            <Icon name="picture" />
            从相册选（可以多选）
          </button>
        </div>
      ) : null}

      {sharing && card ? <ShareSheet card={card} onClose={() => setSharing(false)} /> : null}

      {phase === 'idle' && cards.length ? <Recent cards={cards} onOpen={onOpen} onAll={onAll} /> : null}

      {mock && !busy && phase !== 'staging' && phase !== 'reveal' ? (
        <div className="devbar">
          <span>离线模式 · 模拟识别为</span>
          <select value={mockHint} onChange={(e) => setMockHint(e.target.value)}>
            <option value="">（随机）</option>
            {health?.mockObjects?.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
          <button className="btn ghost small" onClick={stageMock}>
            不拍照试一下
          </button>
        </div>
      ) : null}
    </section>
  )
}
