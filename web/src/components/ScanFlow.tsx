import { useEffect, useRef, useState } from 'react'
import { AUTO_BATCHES, CONTINUE_BATCHES, MAX_LAYER_BATCHES, continueNames } from '../../../shared/search.ts'
import type { Candidate, ChatTurn, Health, IdentifyResult, PickResult, Story, StoryMatch } from '../../../shared/types.ts'
import { api, ApiError, failureOf, type Failure } from '../api.ts'
import { useCountdown } from '../countdown.ts'
import { uid } from '../id.ts'
import { placeholderPhoto, toJpeg } from '../image.ts'
import { mediaOf, memoryFrom, seenFrom, type SavedCard } from '../store.ts'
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

/**
 * One layer of a tiered search (the exact names, or the one step back), with how far it has got (复核 R01).
 * It only moves on once a batch has been searched AND judged, so a failed step is simply run again.
 */
interface Layer {
  match?: StoryMatch // undefined: a server that sent no search plan
  names: string[] // what to send next for more of this layer; [] = searched through (shared/search.ts)
  judged: Set<string> // candidates judged in this layer, sent as `exclude` (with the 图鉴's) so a continue moves on
  pool: Candidate[] // all of them, for 「再找一个人」
  batches: number
  partial: boolean // the latest batch's search was partly missing (tiered: its names are in `names` again)
}
const layerOf = (names: string[], match?: StoryMatch): Layer => ({ match, names, judged: new Set(), pool: [], batches: 0, partial: false })

/** What a scan found and how far it searched, kept so 「继续找找」 / 「再找一个人」 go on instead of starting over. */
interface ScanCtx {
  scanId: string
  ident: IdentifyResult
  note: string
  layers: Layer[] // the exact layer, then at most one step back
  wider?: StoryMatch // the step back this thing allows (works never widen, except a song → a similar song)
  cardLayer: number // the layer the current card came from
  lastPick?: PickResult // the latest verdict without a story: its question is the fallback
  used: Set<string> // stories already turned into cards
  authors: Set<string> // their (non-empty) authors: "再找一个人" means another person, not another answer by the same one
}

/** Long side of the photo sent to identify (the card keeps its own 480px thumb). */
const IDENTIFY_PX = 768
/** One /api/pick call judges at most this many (the server accepts 20; the prompt was tuned on 16). */
const PICK_BATCH = 16
/** A scan usually takes ~10 s; past this, 刘看山 says it is taking a while (design spec: loading feedback). */
const SLOW_MS = 9000
/** Waking the API is usually instant; past this, say that 看山 is getting ready (cold start can take ~30 s). */
const WAKING_MS = 600
const KANSHAN = `${import.meta.env.BASE_URL}kanshan/`
/** Thrown when the user has moved on to new photos mid-search: the old search's result is dropped, not shown. */
const STALE = new Error('stale scan')

/** The identification of exactly these photos and this line, so 「再试一次」 after a later step failed does not pay for it again. */
interface IdentMemo {
  shots: Shot[]
  note: string
  id: IdentifyResult
}

type Hunt = { result: PickResult; layer: number } | 'budget' | 'done'

export function ScanFlow({ cards, health, ready, unsaved, onFlush, onSave, onUpdate, onOpen, onAll }: Props) {
  const cameraRef = useRef<HTMLInputElement>(null)
  const albumRef = useRef<HTMLInputElement>(null)
  const ctx = useRef<ScanCtx | null>(null)
  const selection = useRef(0) // bumped per photo selection; a stale compression result is dropped
  const identMemo = useRef<IdentMemo | null>(null)
  const prefetched = useRef(false)
  const shareBtn = useRef<HTMLButtonElement>(null)
  const [processing, setProcessing] = useState(false) // photos are being resized
  const [phase, setPhase] = useState<Phase>('idle')
  const [shots, setShots] = useState<Shot[]>([])
  const [note, setNote] = useState('')
  const [stageMsg, setStageMsg] = useState('') // some picked photos could not be read; the others are in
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
  const [coolUntil, setCoolUntil] = useState<number>() // a rate limit said when to ask again (复核 R07)
  const [waking, setWaking] = useState(false) // waiting for the API to come up before identifying
  const [notice, setNotice] = useState('')
  const [answer, setAnswer] = useState('')
  const [replying, setReplying] = useState(false)
  const [replyFail, setReplyFail] = useState<Failure>()
  const [chatClosed, setChatClosed] = useState(false)
  const [mockHint, setMockHint] = useState('')
  const [retrying, setRetrying] = useState(false)
  const [stepBack, setStepBack] = useState<StoryMatch>() // searching one step back (生椰拿铁 → 咖啡, a replica → its prototype)
  const [canContinue, setCanContinue] = useState(false) // stopped at the batch budget with more left to read
  const [sharing, setSharing] = useState(false)
  const wait = useCountdown(coolUntil)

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
    setReplyFail(undefined)
    setChatClosed(false)
    setRetrying(false)
    setStepBack(undefined)
    setCanContinue(false)
    ctx.current = null
  }

  /**
   * Resize the picked photos one by one: an unreadable one is left out and said so, the readable ones (in the order
   * picked) still come in, and the photos and line already staged stay (复核 R05). Only when nothing could be read
   * from a fresh pick does it end on an error, with a way back to what was there.
   */
  async function addFiles(files: File[]) {
    if (busy) return
    const fresh = phase !== 'staging'
    const room = MAX_SHOTS - (fresh ? 0 : shots.length)
    const picked = files.slice(0, room)
    if (!picked.length) return
    // Starting a scan, adding more or 重新选 waits for this; a newer selection makes this one stale.
    const mine = ++selection.current
    const was = { phase, card }
    setProcessing(true)
    try {
      // a file counts only when both sizes came out (a big without a thumb is not a usable photo).
      // `big` only goes to identify: 768px since 2026-11-27 — the model calls now cross a relay abroad where upload is
      // the slow part; 768 is 37% smaller than 1024 and named 26/31 test photos the same (AGENTS.md 中转).
      const made = await Promise.allSettled(picked.map(async (f) => ({ big: await toJpeg(f, IDENTIFY_PX, 0.8), thumb: await toJpeg(f, 480, 0.72) })))
      if (mine !== selection.current) return
      const ok = made.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      const bad = made.length - ok.length
      const msg = !bad ? '' : ok.length ? `有 ${bad} 张图片读不出来，先用其他的。` : picked.length > 1 ? '这几张图片都读不出来，换几张试试。' : '这张图片读不出来，换一张试试。'
      if (ok.length) {
        if (fresh) {
          resetScan()
          setNote('')
          setShots(ok)
        } else setShots((prev) => [...prev, ...ok].slice(0, MAX_SHOTS))
        setStageMsg(msg)
        setPhase('staging')
      } else if (!fresh) setStageMsg(msg) // still staging, with what was already there
      else if (was.phase === 'done' && was.card) setNotice(msg) // the card on screen stays
      else {
        setError(msg)
        setErrorFrom('photo')
        setPhase('error')
      }
    } finally {
      if (mine === selection.current) setProcessing(false)
    }
  }

  function stageMock() {
    const p = placeholderPhoto(mockHint || health?.mockObjects?.[0] || '保温杯')
    resetScan()
    setNote('')
    setStageMsg('')
    setShots([{ big: p, thumb: p }])
    setPhase('staging')
  }

  /** Show the chosen title for a beat, then lay the new card face down. */
  async function presentCard(result: PickResult, c: ScanCtx, layer: number) {
    const label = c.ident.label
    const story = result.story!
    // a similar song's story: before asking, 看山 says what he makes of the user's own song. "这次": one search
    // cannot prove nobody ever wrote about it (复核 R15)
    const take = result.match?.kind === 'similar' ? `这次没找到讲《${label}》的故事。${c.ident.take ?? ''}`.trim() : ''
    c.used.add(idOf(story))
    if (story.author) c.authors.add(story.author)
    c.cardLayer = layer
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
      media: c.ident.media || undefined,
    }
    const saved = await onSave(draft)
    setPick(result)
    setCard(saved)
    setFlipped(false)
    setAnswer('')
    setReplyFail(undefined)
    setChatClosed(false)
    setPhase('reveal')
  }

  /**
   * Search one more batch of `L` and judge it; the layer moves on only after both worked. `early`: the first
   * search, already started while 刘看山 named the thing.
   */
  async function step(c: ScanCtx, L: Layer, early?: ReturnType<typeof api.candidates>): Promise<PickResult | null> {
    const id = c.ident
    const sent = L.names
    const r = await (early ?? api.candidates(sent, [...seenFrom(cards), ...L.judged]))
    if (ctx.current !== c) throw STALE
    // not a story already carded, nor another answer by a person already carded (anonymous: by URL only)
    const fresh = r.candidates.filter((x) => !L.judged.has(x.id) && !c.used.has(x.id) && !(x.author && c.authors.has(x.author)))
    if (fresh.length) {
      setFound(fresh.length)
      setTitles(titlesOf(fresh))
    }
    let res: PickResult | null = null
    // judge in batches the server accepts whole; stop at the first story. A server without a plan is always asked
    // (its verdict carries the fallback question).
    for (let i = 0; i < fresh.length || (!L.match && i === 0); i += PICK_BATCH) {
      res = await api.pick(id.label, id.queryNames, fresh.slice(i, i + PICK_BATCH), id.scene, id.media, c.note, L.match)
      if (ctx.current !== c) throw STALE
      // a story from the wider layer is only shown with its label; without one it would pass as an exact match
      if (res.story && L.match && L.match.kind !== 'exact' && res.match?.kind !== L.match.kind) res = { ...res, story: null }
      if (res.story) break
    }
    L.batches++
    L.partial = r.partial
    L.names = continueNames(r.searchMeta, sent)
    for (const x of r.candidates) {
      if (!L.judged.has(x.id)) L.pool.push(x)
      L.judged.add(x.id)
    }
    if (res && !res.story) c.lastPick = res
    return res?.story ? res : null
  }

  /**
   * Run the tiered search on from where it got to. `quota`: batches this call may run, per layer and in all.
   * The exact layer goes first whenever it has more and quota; once it is searched through, or its quota for this call
   * is spent, the search steps back (user's call 2026-11-25: a labelled 咖啡 card beats a stop — the card says what it
   * is, so stepping back before the exact layer is done claims nothing false). Ends with a story, at the budget with
   * more left ('budget': 「继续找找」 goes on, exact layer first), or with everything searched ('done'). A layer past
   * MAX_LAYER_BATCHES counts as searched through.
   */
  async function hunt(c: ScanCtx, quota: { exact: number; wider: number; total: number }, early?: ReturnType<typeof api.candidates>): Promise<Hunt> {
    const open = (L?: Layer) => !!L && L.names.length > 0 && L.batches < MAX_LAYER_BATCHES
    for (;;) {
      const [exact, wider] = c.layers
      const k = quota.total <= 0 ? -1 : open(exact) && quota.exact > 0 ? 0 : open(wider) && quota.wider > 0 ? 1 : -1
      if (k < 0) {
        if (!wider && c.wider && quota.total > 0 && quota.wider > 0) {
          // one step back, said out loud: 生椰拿铁 → stories about 咖啡; a replica → its prototype. Its own judged set:
          // a story rejected for the photo may fit its prototype; the 图鉴's stories stay excluded.
          c.layers.push(layerOf([c.wider.topic], c.wider))
          continue
        }
        return open(exact) || open(wider) ? 'budget' : 'done'
      }
      const L = c.layers[k]
      quota.total--
      quota[k ? 'wider' : 'exact']--
      setStepBack(k ? c.wider : undefined)
      setRetrying(!k && L.batches > 0)
      const r = await step(c, L, early)
      early = undefined
      if (r) return { result: r, layer: k }
    }
  }

  /** What the search came to: a card, or a no-card ending that says honestly how far it got. */
  async function finish(c: ScanCtx, out: Hunt) {
    if (typeof out === 'object') return await presentCard(out.result, c, out.layer)
    const id = c.ident
    const take = id.take ? ` ${id.take}` : ''
    const fallbackQuestion = id.media ? `你和${id.label}有什么故事吗？` : `你的${id.label}有什么故事吗？`
    const name = id.media === 'song' ? `《${id.label}》` : id.label
    const [exact, widerLayer] = c.layers
    const wider = widerLayer?.match
    const more = (L?: Layer) => !!L && L.names.length > 0 && L.batches < MAX_LAYER_BATCHES
    const song = id.media === 'song' ? take : ''
    // 'budget': not everything was read, so it must not say nobody wrote about it (复核 R01)
    const nobody =
      out === 'budget'
        ? more(exact)
          ? !wider
            ? `这次先翻到这儿，讲${name}的还有一些没看完。${song}`
            : more(widerLayer)
              ? `这次先翻到这儿，讲${name}和${wider.topic}的都还有一些没看完。${song}`
              : `这次先翻到这儿：讲${name}的还有一些没看完，退一步找${wider.topic}也没挑到合适的。${song}`
          : `这次没找到讲${name}的亲身经历，讲${wider?.topic ?? name}的还有一些没看完。${song}`
        : id.media === 'song'
          ? wider?.kind === 'similar'
            ? `这次没找到讲${name}的亲身经历，相似的${wider.topic}也没挑到合适的。${take}`
            : `这次没找到讲${name}的亲身经历。${take}`
          : wider
            ? `这次没找到讲${id.label}的亲身经历，退一步找${wider.topic}也没挑到合适的。`
            : `这次没找到有人讲过${id.label}的亲身经历。`
    setCanContinue(out === 'budget')
    setRetrying(false)
    setPick({ story: null, note: nobody, question: c.lastPick?.question || fallbackQuestion, checked: c.lastPick?.checked ?? 0 })
    setPhase('done')
  }

  function failed(e: unknown) {
    if (e === STALE) return
    const f = failureOf(e)
    setWaking(false)
    setRetrying(false)
    setError(f.message)
    setErrorFrom(f.final ? 'final' : 'scan')
    setCoolUntil(f.retryAt)
    setPhase('error')
  }

  async function run() {
    if (!shots.length || processing) return
    resetScan()
    setStageMsg('')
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
      // Tiered search (the server sent a plan): the exact names first, then at most one step back, each layer within
      // a batch budget (shared/search.ts). A server without a plan gets the old flow: everyday name, then the broader
      // names once.
      const plan = id.searchPlan
      const ex = plan?.expansion
      const c: ScanCtx = {
        scanId: uid(),
        ident: id,
        note: line,
        layers: [layerOf(plan ? plan.exactNames : id.queryNames, plan ? { kind: 'exact', topic: id.label } : undefined)],
        wider: plan && ex && (!id.media || (ex.kind === 'similar' && id.media === 'song')) ? { kind: ex.kind, topic: ex.name } : undefined,
        cardLayer: 0,
        used: new Set(),
        authors: new Set(),
      }
      ctx.current = c
      // search while the user reads 刘看山's first line
      const searching = api.candidates(c.layers[0].names, seenFrom(cards))
      searching.catch(() => {}) // a failure during the pause is handled at the await below, not reported as unhandled
      await sleep(1400)
      if (ctx.current !== c) return
      setPhase('searching')
      await searching
      setPhase('picking')

      if (plan) return await finish(c, await hunt(c, { exact: AUTO_BATCHES.exact, wider: AUTO_BATCHES.wider, total: AUTO_BATCHES.exact + AUTO_BATCHES.wider }, searching))
      // old server, no plan: the everyday name, then the broader names once
      const L = c.layers[0]
      let result = await step(c, L, searching)
      let partial = L.partial
      if (!result && id.queryNames.length > 1) {
        setRetrying(true)
        L.names = id.queryNames.slice(1)
        result = await step(c, L)
        partial ||= L.partial
      }
      L.names = id.queryNames // 「再找一个人」 / a retry search these again
      if (!result && partial) throw new ApiError('知乎那边有一部分没搜完，照片还在，再试一次也许就有了', 'partial')
      await finish(c, result ? { result, layer: 0 } : 'done')
    } catch (e) {
      failed(e)
    }
  }

  /** 「继续找找」 / retry after a failed step: go on from where this scan's search got to, with a fresh small budget. */
  async function resume() {
    const c = ctx.current
    if (!c || processing || wait) return
    setCanContinue(false)
    setNotice('')
    setChosenTitle('')
    setRetrying(true)
    setPhase('picking')
    try {
      await finish(c, await hunt(c, { exact: CONTINUE_BATCHES, wider: CONTINUE_BATCHES, total: CONTINUE_BATCHES }))
    } catch (e) {
      failed(e)
    }
  }

  /** Same thing, another stranger: re-read what this layer already fetched, then read on in it. */
  async function another() {
    const c = ctx.current
    if (!c || !card || processing || wait) return // new photos are coming in: the old card's search must not start
    const { ident: id } = c
    const L = c.layers[c.cardLayer]
    setNotice('')
    setChosenTitle('')
    setRetrying(false)
    setPhase('picking')
    try {
      const unseen = L.pool.filter((x) => !c.used.has(x.id) && !(x.author && c.authors.has(x.author)))
      let result: PickResult | null = null
      for (let i = 0; i < unseen.length && !result?.story; i += PICK_BATCH) {
        const batch = unseen.slice(i, i + PICK_BATCH)
        setFound(batch.length)
        setTitles(titlesOf(batch))
        result = await api.pick(id.label, id.queryNames, batch, id.scene, id.media, c.note, L.match)
        if (ctx.current !== c) return
        if (result.story && L.match && L.match.kind !== 'exact' && result.match?.kind !== L.match.kind) result = null // must come back labelled
      }
      if (!result?.story && L.names.length && L.batches < MAX_LAYER_BATCHES) {
        setRetrying(true)
        result = await step(c, L)
      }
      if (ctx.current !== c) return
      if (result?.story) return await presentCard(result, c, c.cardLayer)
      setNotice(`暂时没找到别人讲过${L.match && L.match.kind !== 'exact' ? L.match.topic : id.label}了。`)
    } catch (e) {
      if (e === STALE || ctx.current !== c) return
      const f = failureOf(e)
      setNotice(f.message)
      setCoolUntil(f.retryAt)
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
    setReplyFail(undefined)
    setCard({ ...card, talk: turns }) // show the answer right away
    setAnswer('')
    try {
      const others = cards.filter((x) => x.id !== card.id) // this card's own facts travel in `turns` / `note`
      const r = await api.reply(card.label, card.story.excerpt, turns, memoryFrom(others), card.userNote ?? '', mediaOf(card), card.match)
      const updated: SavedCard = {
        ...card,
        talk: [...turns, { by: 'kanshan', text: r.reply }, ...(r.ask ? [{ by: 'kanshan' as const, text: r.ask, ask: true }] : [])],
        answer: card.answer ?? text,
        reply: r.reply,
        memoryNote: r.memoryNote || card.memoryNote,
      }
      setCard(updated)
      onUpdate(updated)
    } catch (e) {
      setCard(card) // the answer is not kept until 看山 has heard it; it goes back into the box
      setAnswer(text)
      setReplyFail(failureOf(e, '看山没听清，再发一次？')) // why, and how long to wait when rate limited (复核 R07)
    } finally {
      setReplying(false)
    }
  }

  const label = ident?.label ?? ''
  const talk = card?.talk ?? []
  const chatOpen = !!card && !chatClosed && !!talk.at(-1)?.ask
  const chatOver = !!card && !chatOpen && !replying
  // The number on screen is the stored one: a card first kept only in memory is renumbered when it lands (复核 R04).
  // Only `no` comes from the 图鉴; the rest (an answer still on its way) stays this view's.
  const shown = card && { ...card, no: cards.find((x) => x.id === card.id)?.no ?? card.no }
  const name = ident?.media === 'song' ? `《${label}》` : label

  let mood: Mood = 'hello'
  let say = '拍一样身边的东西，或者传张游戏、听歌的截图。我去知乎找找，有谁也记得它。'
  if (phase === 'staging') [mood, say] = ['hello', stageMsg || (shots.length < MAX_SHOTS ? '第一张是主角。还可以再加两张，或者跟我说说它。' : '看清楚了。有什么想跟我说的吗？')]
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
            ? `这次没找到讲${label}的。它是照着${stepBack.topic}建的，我去找找讲${stepBack.topic}的……`
            : stepBack.kind === 'similar'
              ? `这次没找到讲${name}的。我知道一首相似的：${stepBack.topic}，去找找讲它的……`
              : `这次没找到讲${label}的。我退一步，找找讲${stepBack.topic}的……`
          : retrying
            ? '这些都不太合适，再往后翻翻……'
            : slow
              ? '还在翻，别急。好故事有时候藏得深。'
              : found
                ? `翻到 ${found} 段，一段段看……`
                : '再找找……',
    ]
  if (phase === 'reveal') [mood, say] = [flipped ? poseFor(pick?.mood, 'hello') : 'hello', flipped ? (pick?.note ?? '') : '找到一个人。翻开看看？']
  if (phase === 'done') [mood, say] = card ? [poseFor(card.mood, 'idle'), notice || pick?.note || card.note] : ['sleepy', notice || pick?.note || '']
  if (phase === 'refused') [mood, say] = ['sleepy', REFUSE[ident?.kind ?? 'unclear']]
  if (phase === 'error') [mood, say] = ['sleepy', error]

  const onFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = [...(e.target.files ?? [])]
    e.target.value = ''
    if (fs.length) void addFiles(fs)
  }

  const showCard = !!shown && (phase === 'reveal' || phase === 'done')
  // a scan that failed (network, cold start, busy) can go again with the same photos and line (review 2026-11-24 B11);
  // a failure mid-search goes on from where it got to instead of paying for the first batches again
  const canRetry = phase === 'error' && errorFrom === 'scan' && shots.length > 0
  // an unreadable new photo must not strand the photos and line that were staged before
  const canBack = phase === 'error' && errorFrom !== 'final' && shots.length > 0
  const later = (s: string) => (wait ? `${s}（${wait} 秒后）` : s)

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
            setStageMsg('')
            setPhase('idle')
          }}
        />
      ) : showCard ? (
        <CardReveal
          card={shown}
          flipped={flipped}
          unsaved={unsaved.has(shown.id)}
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

      {showCard && flipped && unsaved.has(shown.id) ? <UnsavedNote onFlush={onFlush} /> : null}

      {phase === 'picking' ? <Peek titles={titles} chosen={chosenTitle} /> : null}

      <Kanshan mood={mood} say={say} />

      {phase === 'done' && card ? (
        <Chat
          talk={talk}
          open={chatOpen}
          answer={answer}
          onAnswer={setAnswer}
          replying={replying}
          failed={replyFail}
          onSend={() => void sendAnswer()}
          onSkip={() => setChatClosed(true)}
        />
      ) : null}

      {!busy && phase !== 'staging' && phase !== 'reveal' && !chatOpen && !replying ? (
        <div className="actions">
          {phase === 'done' && !card && canContinue && ctx.current ? (
            <button className="btn primary big" disabled={processing || wait > 0} onClick={() => void resume()}>
              {later('继续找找')}
            </button>
          ) : null}
          {phase === 'done' && card && chatOver ? (
            <button ref={shareBtn} className="btn soft" onClick={() => setSharing(true)}>
              把这封信分享出去
            </button>
          ) : null}
          {phase === 'done' && card && chatOver && ctx.current ? (
            <button className="btn soft" disabled={processing || wait > 0} onClick={() => void another()}>
              {later(`再找一个人讲${label}`)}
            </button>
          ) : null}
          {canRetry ? (
            <button className="btn primary big" disabled={processing || wait > 0} onClick={() => void (ctx.current ? resume() : run())}>
              {later('用这些照片再试一次')}
            </button>
          ) : null}
          {canBack ? (
            <button
              className="btn soft"
              disabled={processing}
              onClick={() => {
                setStageMsg('')
                setPhase('staging')
              }}
            >
              回到准备页
            </button>
          ) : null}
          <button className={`btn ${canRetry || canContinue ? 'outline' : 'primary big'}`} disabled={processing} onClick={() => cameraRef.current?.click()}>
            <Icon name="camera" />
            {processing ? '在收照片……' : phase === 'idle' ? '拍一样东西' : canRetry ? '换一张拍' : '再拍一样'}
          </button>
          <button className="btn outline" disabled={processing} onClick={() => albumRef.current?.click()}>
            <Icon name="picture" />
            从相册选（可以多选）
          </button>
        </div>
      ) : null}

      {sharing && shown ? <ShareSheet card={shown} onClose={() => setSharing(false)} returnTo={shareBtn} /> : null}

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
