import type { Candidate, ChatTurn, IdentifyResult, Media, MemoryItem, PickResult, ReplyResult } from '../shared/types.ts'
import { config, llmLive, zhihuLive } from './config.ts'
import { fallbackExcerpt, trimExcerpt, verifyExcerpt } from './excerpt.ts'
import { findFixture, fixtureCandidates, fixtureObjects } from './fixtures.ts'
import { chatJson } from './llm.ts'
import { MAX_USER_TURNS, NOTE_EXAMPLES, identifyMessages, pickMessages, replyMessages } from './prompts.ts'
import { searchZhihu } from './zhihu.ts'

const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '')
export const MEDIA: Media[] = ['game', 'song', 'video']
/** One length for a work's title everywhere (identify, card label, pick, reply): never cut before display. */
export const TITLE_MAX = 60
const pickRandom = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]

// ---------- 1. identify ----------

/** `image`: one photo, or the main photo first and up to two more of the same scene. `note`: the user's optional line. */
export async function identify(image: string | string[], mockHint?: string, model = config.visionModel, note = ''): Promise<IdentifyResult> {
  if (!llmLive()) {
    const label = mockHint && fixtureObjects().includes(mockHint) ? mockHint : pickRandom(fixtureObjects()) ?? '保温杯'
    return { kind: 'object', media: '', label, queryNames: [label], remark: `（模拟识别）这看起来是${label}。`, scene: '', memo: note ? `（模拟）${clip(note, 30)}` : '' }
  }
  const r = await chatJson<Partial<IdentifyResult> & { landmark?: string; title?: string; artist?: string }>(model, identifyMessages(image, note), {
    maxTokens: 300,
    temperature: 0.2,
  })
  const kind = (['object', 'person', 'sensitive', 'unclear'] as const).includes(r.kind as never) ? (r.kind as IdentifyResult['kind']) : 'unclear'
  const media: Media = kind === 'object' && MEDIA.includes(r.media as never) ? (r.media as Media) : ''
  const generic = Array.isArray(r.queryNames) ? r.queryNames.map((n) => clip(n, 8)).filter(Boolean) : []
  // A recognized landmark or work searches by its own name first: "铁塔" alone finds stories about a
  // different tower, "射击游戏" stories about some other game.
  const title = media ? clip(r.title, TITLE_MAX) : '' // full work titles run long ("辉夜大小姐想让我告白：天才们的恋爱头脑战")
  const artist = media === 'song' && title ? clip(r.artist, 20) : ''
  // Song titles are everyday phrases: on 6 songs (2026-11-18) the bare title found 0-2 on-topic results
  // out of ~20 for most, "陈雪凝的《没有人心疼我》" 5-17. The generic names ("流行歌曲") are useless for songs.
  const named =
    media === 'song' && title ? [`${artist ? `${artist}的` : ''}《${title}》`, `《${title}》`] : [media ? title : kind === 'object' ? clip(r.landmark, 8) : '']
  const queryNames = [...new Set([...named, ...(media === 'song' && title ? [] : generic)].filter(Boolean))].slice(0, 3)
  const label = title || (queryNames[0] ?? '') // the everyday name (or landmark / title) doubles as the card label
  return {
    kind: kind === 'object' && !label ? 'unclear' : kind,
    media,
    label,
    queryNames,
    remark: clip(r.remark, 40),
    scene: clip(r.scene, 40),
    memo: note ? clip(r.memo, 40) : '',
  }
}

// ---------- 2. search ----------

// Round-5 hit rates: "关于X 你有什么难忘的事" 68% first-person, "X 经历 记忆" 54%, "X 故事" 26% (fiction-heavy).
export const queriesFor = (name: string) => [`关于${name} 你有什么难忘的事`, `${name} 经历 记忆`]

const MIN_TEXT = 60
// A card links back to the source thread, so never surface self-harm threads, however warm the excerpt.
const UNSAFE = /自杀|轻生|想死|不想活|活着的理由|活下去的理由|结束生命|结束自己|寻死|割腕|跳楼|安眠药/
// Questions that solicit invented stories. On the 470 labelled research candidates this title filter
// removed 3 (all fiction) and 0 usable stories; the model alone kept picking the 拖鞋 horror one.
const FICTION_TITLE = /寒意|细思极恐|恐怖|灵异|诡异|毛骨悚然|鬼故事|闹鬼|撞鬼|脑洞|短篇|小说|悬疑|惊悚|瘆人|吓人/

/** Deterministic pre-filter applied before the model sees anything (also used by scripts/eval-pick.ts). */
export const keepCandidate = (c: Candidate) =>
  c.text.length >= MIN_TEXT && !UNSAFE.test(c.title) && !UNSAFE.test(c.text) && !FICTION_TITLE.test(c.title)
const ENOUGH = 8
const MAX_TO_JUDGE = 16

export async function findCandidates(names: string[], exclude: string[]) {
  const seen = new Set(exclude)
  const out: Candidate[] = []
  const queries: string[] = []
  const failures: unknown[] = []
  let usedName = names[0] ?? ''
  for (const name of names.slice(0, 2)) {
    usedName = name
    let batch: Candidate[]
    if (zhihuLive()) {
      const qs = queriesFor(name)
      queries.push(...qs)
      const results = await Promise.allSettled(qs.map(searchZhihu))
      batch = []
      for (const [i, result] of results.entries()) {
        if (result.status === 'fulfilled') batch.push(...result.value)
        else {
          failures.push(result.reason)
          console.warn(`[search] ${qs[i]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`)
        }
      }
    } else {
      queries.push(`（离线样本）${name}`)
      batch = fixtureCandidates(name).map(({ live: _l, label: _b, ...c }) => c)
    }
    for (const c of batch) {
      if (seen.has(c.id) || !keepCandidate(c)) continue
      seen.add(c.id)
      out.push(c)
    }
    if (out.length >= ENOUGH) break
  }
  if (!out.length && failures.length) throw failures[0]
  // Round-5 labels: answers 72% usable / 3% fiction; articles 40% usable / 19% fiction. Answers first.
  const ordered = [...out.filter((c) => c.contentType === 'Answer'), ...out.filter((c) => c.contentType !== 'Answer')]
  return { candidates: ordered.slice(0, MAX_TO_JUDGE), usedName, queries }
}

// ---------- 3. pick ----------

interface PickRaw {
  verdicts?: { id: string; usable: boolean; type: string }[]
  chosen?: string | null
  excerpt?: string
  note?: string
  question?: string
}

// The note prompt bans these, but the flash model slips on ~1 in 5 (2026-11-18 evals). Usually the slip
// is a tacked-on verdict clause ("…，这距离感挺真实的。"); dropping that clause leaves the concrete part.
const NOTE_BANNED = /真实|陪伴|时光|岁月|一定很|一定是|温柔|治愈|承载|藏着|容器|朴素|见证|画面感|作者|文字/
// The model sometimes lifts half an example into an unrelated note ("…连回程的车费都算好了" on a game card).
const copiesExample = (n: string) => NOTE_EXAMPLES.some(({ text: ex }) => [...Array(Math.max(0, ex.length - 5)).keys()].some((i) => n.includes(ex.slice(i, i + 6))))

export function cleanNote(note: string, label: string): string {
  const fallback = `有人这样记得${label}。`
  const n = note.trim()
  if (!n || /你/.test(n) || /[？?]\s*$/.test(n) || copiesExample(n)) return fallback // misaddressed the stranger, asked instead of said, or parroted
  if (!NOTE_BANNED.test(n)) return n
  const cut = n.lastIndexOf('，')
  const head = cut > 0 ? n.slice(0, cut) : ''
  return head.length >= 8 && !NOTE_BANNED.test(head) && NOTE_BANNED.test(n.slice(cut)) ? `${head}。` : fallback
}

function toStory(c: Candidate, excerpt: string, source: 'model' | 'fallback') {
  const { url, title, author, avatar, votes, comments, contentType, editTime } = c
  return { url, title, author, avatar, votes, comments, contentType, editTime, excerpt, excerptSource: source }
}

/** Does this candidate talk about the song (not just use the words of its title)? */
export function mentionsSong(c: Candidate, title: string) {
  const s = `${c.title}\n${c.text}`
  if (s.includes(`《${title}》`)) return true
  for (let i = s.indexOf(title); i >= 0; i = s.indexOf(title, i + 1)) {
    if (/歌|曲|唱|听/.test(s.slice(Math.max(0, i - 15), i + title.length + 15))) return true
  }
  return false
}

export async function pick(label: string, names: string[], candidates: Candidate[], scene = '', media: Media = '', userNote = ''): Promise<PickResult> {
  const fallbackQuestion = media ? `你和${label}有什么故事吗？` : `你的${label}有什么故事吗？`
  // The model alone matched "没有人心疼我" to a story about someone saying "你好让人心疼".
  if (media === 'song' && names.some((n) => n.includes(`《${label}》`))) candidates = candidates.filter((c) => mentionsSong(c, label))
  if (!candidates.length) {
    return { story: null, note: `这次没找到有人讲过${label}的故事。`, question: fallbackQuestion, checked: 0 }
  }
  if (!llmLive()) return mockPick(label, names, candidates)

  const artist = media === 'song' ? names[0]?.match(/^(.+)的《(.+)》$/)?.[1] : undefined
  const r = await chatJson<PickRaw>(config.textModel, pickMessages(label, candidates, scene, media, artist, userNote), {
    maxTokens: 1200,
    temperature: 0.3,
    validate: (x) => Array.isArray(x.verdicts)
      && x.verdicts.every((v) => v !== null && typeof v === 'object' && typeof v.id === 'string')
      && (x.chosen == null || typeof x.chosen === 'string'),
  })
  const chosenId = typeof r.chosen === 'string' ? r.chosen.trim() : ''
  const chosen = chosenId ? candidates[Number(chosenId.replace(/\D/g, '')) - 1] : undefined
  // hold the model to its own verdict: only a first-person, object-central story may be chosen
  const verdict = Array.isArray(r.verdicts) ? r.verdicts.find((v) => v.id === chosenId) : undefined
  const consistent = !!verdict && verdict.usable === true && verdict.type === 'E'
  const note = clip(r.note, 60)
  const question = clip(r.question, 40) || fallbackQuestion
  if (!chosen || !consistent) {
    if (chosen) console.warn(`[pick] chosen ${chosenId} contradicts its verdict ${JSON.stringify(verdict)}; dropped`)
    return { story: null, note: `这次没找到有人讲过${label}的亲身经历。`, question, checked: candidates.length }
  }

  // Tried (2026-11-18): forcing the excerpt to contain the object's name by cutting around the first
  // mention. It made cards worse: the model quotes the moving part, the mention is usually in the
  // set-up sentence. Centrality is enforced in the prompt instead.
  const verified = verifyExcerpt(r.excerpt ?? '', chosen.text)
  const rawExcerpt = verified ?? fallbackExcerpt(chosen.text, [label, ...names])
  const excerpt = trimExcerpt(rawExcerpt)
  if (excerpt !== rawExcerpt) console.log(`[pick] excerpt trimmed ${rawExcerpt.length}→${excerpt.length}`)
  if (!verified) console.warn(`[pick] excerpt not verbatim, fell back. model said: ${clip(r.excerpt, 60)}`)
  return { story: toStory(chosen, excerpt, verified ? 'model' : 'fallback'), note: cleanNote(verified ? note : '', label), question, checked: candidates.length }
}

function mockPick(label: string, names: string[], candidates: Candidate[]): PickResult {
  const labelled = candidates.map((c) => ({ c, f: findFixture(c.id) }))
  const usable = labelled.filter((x) => x.f?.label.usable)
  const pool = usable.filter((x) => x.c.author).length ? usable.filter((x) => x.c.author) : usable
  const hit = pool.length ? pickRandom(pool) : null
  if (!hit) return { story: null, note: `（模拟）这次没找到有人讲过${label}的故事。`, question: `你的${label}有什么故事吗？`, checked: candidates.length }
  const quote = hit.f?.label.quote ? verifyExcerpt(hit.f.label.quote, hit.c.text) : null
  const excerpt = trimExcerpt(quote ?? fallbackExcerpt(hit.c.text, [label, ...names]))
  return {
    story: toStory(hit.c, excerpt, quote ? 'model' : 'fallback'),
    note: '（模拟）有人把它记了很多年。',
    question: `你身边这件${label}，是怎么来的？`,
    checked: candidates.length,
  }
}

// ---------- 4. reply ----------

/** `turns` starts with 刘看山's question and ends with the user's latest line (validated by the route). */
export async function reply(label: string, excerpt: string, turns: ChatTurn[], memory: MemoryItem[], userNote = ''): Promise<ReplyResult> {
  const userTurns = turns.filter((t) => t.by === 'user').length
  if (!llmLive()) {
    const said = turns.filter((t) => t.by === 'user').map((t) => t.text).join('，')
    return { reply: '（模拟）记下了。', ask: userTurns < MAX_USER_TURNS ? `（模拟）后来呢？` : '', memoryNote: clip(said, 40) }
  }
  const r = await chatJson<Partial<ReplyResult>>(config.textModel, replyMessages(label, excerpt, turns, memory, userNote), { maxTokens: 300 })
  let ask = userTurns < MAX_USER_TURNS ? clip(r.ask, 40) : ''
  if (ask && !/[？?]$/.test(ask)) ask = '' // a follow-up must be a question; anything else would read as a second reply
  return { reply: clip(r.reply, 100) || '记下了。', ask, memoryNote: clip(r.memoryNote, 40) }
}
