import type { Candidate, ChatTurn, IdentifyResult, MatchMode, Media, MemoryItem, PickResult, ReplyResult, SearchPlan, StoryMatch } from '../shared/types.ts'
import { MOODS, type Mood } from '../shared/types.ts'
import { prepareCandidate } from './candidate.ts'
export { keepCandidate } from './candidate.ts'
import { config, llmLive, zhihuLive } from './config.ts'
import { containsEvidence, fallbackExcerpt, trimExcerpt, verifyExcerpt } from './excerpt.ts'
import { findFixture, fixtureCandidates, fixtureObjects } from './fixtures.ts'
import { chatJson } from './llm.ts'
import { MAX_USER_TURNS, NOTE_EXAMPLES, identifyMessages, pickMessages, replyMessages } from './prompts.ts'
import { remaining, type RequestTime } from './util.ts'
import { searchZhihu } from './zhihu.ts'
import { cleanSongTake, parseSongName } from './song.ts'

const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '')
export const MEDIA: Media[] = ['game', 'song', 'video']
/** One length for a work's title everywhere (identify, card label, pick, reply): never cut before display. */
export const TITLE_MAX = 60
const pickRandom = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]

// ---------- 1. identify ----------

type IdentifyRaw = Partial<IdentifyResult> & { landmark?: string; title?: string; artist?: string; expansion?: SearchPlan['expansion']; takeLyric?: unknown }

function tieredNames(raw: IdentifyRaw, media: Media, title: string, artist: string) {
  const aliases = Array.isArray(raw.queryNames) ? raw.queryNames.map(n => clip(n, TITLE_MAX)).filter(Boolean) : []
  const landmark = clip(raw.landmark, TITLE_MAX)
  const label = media ? title : landmark || aliases[0] || ''
  // A style or replica can suggest the original's name without identifying the photographed site.
  if (!label) return null
  if (!media && !landmark && (label === '钟楼' || label === '铁塔')) {
    const styleOnly = /仿建|仿造|仿照|仿制|仿[^，。]*(?:钟楼|铁塔)|风格的?(?:钟楼|铁塔)/
    if ([clip(raw.scene, 40), ...aliases].some(s => styleOnly.test(s))) return null
  }
  const expansion = raw.expansion
  if (media === 'song') {
    const bare = `《${title}》`
    const exactNames = artist ? [`${artist}的${bare}`, bare] : [bare]
    const similar = expansion?.kind === 'similar' && parseSongName(expansion.name, title)
    const searchPlan: SearchPlan = { exactNames }
    if (similar) searchPlan.expansion = { kind: 'similar', name: similar.name }
    const take = cleanSongTake(raw.take, title, raw)
    return { label, queryNames: exactNames, searchPlan, ...(take && { take }) }
  }
  // For landmarks an upper category ("铁塔") introduces unrelated places. Only a confirmed prototype qualifies.
  const allowedKind = landmark ? 'prototype' : 'category'
  const expansionName = clip(expansion?.name, TITLE_MAX)
  const expand = !media && expansion?.kind === allowedKind && expansionName && expansionName !== label
  const names = [label, ...aliases]
  const exactNames = [...new Set(names.filter(n => n && !(expand && n === expansionName)))].slice(0, 2)
  const searchPlan: SearchPlan = { exactNames }
  if (expand) {
    const protoPlace = expansion.kind === 'prototype' && clip(expansion.protoPlace, TITLE_MAX)
    searchPlan.expansion = { kind: expansion.kind, name: expansionName, ...(protoPlace && { protoPlace }) }
  }
  return { label, queryNames: exactNames, searchPlan }
}

/** `image`: one photo, or the main photo first and up to two more of the same scene. `note`: the user's optional line. */
export async function identify(image: string | string[], mockHint?: string, model = config.visionModel, note = '', time?: RequestTime, mode?: MatchMode): Promise<IdentifyResult> {
  if (!llmLive()) {
    const label = mockHint && fixtureObjects().includes(mockHint) ? mockHint : pickRandom(fixtureObjects()) ?? '保温杯'
    return { kind: 'object', media: '', label, queryNames: [label], ...(mode && { searchPlan: { exactNames: [label] } }), remark: `（模拟识别）这看起来是${label}。`, scene: '', memo: note ? `（模拟）${clip(note, 30)}` : '' }
  }
  const r = await chatJson<IdentifyRaw>(model, identifyMessages(image, note, mode), {
    time,
    maxTokens: mode ? 420 : 300,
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
  const description = { remark: clip(r.remark, 40), scene: clip(r.scene, 40), memo: note ? clip(r.memo, 40) : '' }
  if (mode === 'tiered-v1') {
    const plan = tieredNames(r, media, title, artist)
    if (kind !== 'object' || !plan) {
      return { kind: kind === 'object' ? 'unclear' : kind, media: '', queryNames: [], label: '', ...description }
    }
    return { kind, media, ...description, ...plan }
  }
  const named =
    media === 'song' && title ? [`${artist ? `${artist}的` : ''}《${title}》`, `《${title}》`] : [media ? title : kind === 'object' ? clip(r.landmark, 8) : '']
  const queryNames = [...new Set([...named, ...(media === 'song' && title ? [] : generic)].filter(Boolean))].slice(0, 3)
  const label = title || (queryNames[0] ?? '') // the everyday name (or landmark / title) doubles as the card label
  return {
    kind: kind === 'object' && !label ? 'unclear' : kind,
    media,
    label,
    queryNames,
    ...description,
  }
}

// ---------- 2. search ----------

// Round-5 hit rates: "关于X 你有什么难忘的事" 68% first-person, "X 经历 记忆" 54%, "X 故事" 26% (fiction-heavy).
export const queriesFor = (name: string) => [`关于${name} 你有什么难忘的事`, `${name} 经历 记忆`]

const ENOUGH = 8
const MAX_TO_JUDGE = 16

export async function findCandidates(names: string[], exclude: string[], time: RequestTime = { deadline: Date.now() + config.searchDeadlineMs }, mode?: MatchMode) {
  const song = mode === 'tiered-v1' && names.length === 1 && parseSongName(names[0])
  if (song) names = [song.name, `《${song.title}》`]
  const planned = [...new Set(names)].slice(0, 2)
  const pending = new Set<string>()
  const seen = new Set(exclude)
  const sourceName = new Map<string, string>()
  const out: Candidate[] = []
  const queries: string[] = []
  const failures: unknown[] = []
  let answered = 0 // queries that came back, even if everything they found was excluded
  let usedName = names[0] ?? ''
  const attemptedNames: string[] = []
  for (const name of planned) {
    try {
      remaining(time)
    } catch (e) {
      failures.push(e)
      break
    }
    attemptedNames.push(name)
    usedName = name
    let batch: Candidate[]
    if (zhihuLive()) {
      const qs = queriesFor(name)
      queries.push(...qs)
      const results = await Promise.allSettled(qs.map(q => searchZhihu(q, time)))
      batch = []
      for (const result of results) {
        if (result.status === 'fulfilled') {
          answered++
          batch.push(...result.value)
        }
        else {
          failures.push(result.reason)
          pending.add(name)
        }
      }
    } else {
      queries.push(`（离线样本）${name}`)
      answered++
      batch = fixtureCandidates(name).map(prepareCandidate).filter((c): c is Candidate => c !== null)
    }
    for (const c of batch) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      sourceName.set(c.id, name)
      out.push(c)
    }
    if (out.length >= ENOUGH) break
  }
  time.signal?.throwIfAborted()
  // Only a search where nothing came back is an error. Retrying a partly failed name can bring back only candidates
  // already judged while the failed query fails again: that is an empty, partial batch (continueNames keeps the name).
  if (!answered && failures.length) throw failures[0]
  // Round-5 labels: answers 72% usable / 3% fiction; articles 40% usable / 19% fiction. Answers first.
  const ordered = [...out.filter((c) => c.contentType === 'Answer'), ...out.filter((c) => c.contentType !== 'Answer')]
  for (const c of ordered.slice(MAX_TO_JUDGE)) pending.add(sourceName.get(c.id)!)
  const continueNames = planned.filter(name => pending.has(name) || !attemptedNames.includes(name))
  return { candidates: ordered.slice(0, MAX_TO_JUDGE), usedName, queries, attemptedNames, continueNames,
    partial: failures.length > 0, hasUndelivered: ordered.length > MAX_TO_JUDGE }
}

// ---------- 3. pick ----------

interface PickRaw {
  noteEvidence?: unknown
  mood?: Mood
  verdicts?: { id: string; usable: boolean; type: string }[]
  chosen?: string | null
  excerpt?: string
  note?: string
  question?: string
  protoPlace?: unknown
}

const prototypeFallback = '拍这张照片时，你是路过这里，还是专程来的？'

function prototypeQuestion(raw: PickRaw, label: string, topic: string): string {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
  const place = normalize(clip(raw.protoPlace, TITLE_MAX)).replace(/(.)市$/u, '$1')
  const question = raw.question?.trim()
  if (!question || question.length > 40 || !place || /^(?:未知|不详|不确定|unknown)$/u.test(place)) return prototypeFallback

  const original = normalize(topic)
  const blocked = [place, original]
  if (original.startsWith(place) && original.length > place.length) blocked.push(original.slice(place.length))
  const localName = normalize(label)
  // A venue may be mentioned without its building suffix (澳门巴黎人酒店 → 澳门巴黎人).
  // Mask each complete local mention, leaving a separate 巴黎 in the same question visible.
  const shortName = localName.replace(/(?:酒店|铁塔|塔楼|钟楼)$/u, '')
  let remaining = normalize(question)
  for (const name of [localName, shortName]) {
    if (name && !blocked.includes(name)) remaining = remaining.replaceAll(name, '\0')
  }
  return blocked.some(term => term && remaining.includes(term)) ? prototypeFallback : question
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

function toStory(c: Candidate, excerpt: ReturnType<typeof trimExcerpt>, source: 'model' | 'fallback') {
  const { url, title, author, avatar, votes, comments, contentType, editTime } = c
  return { url, title, author, avatar, votes, comments, contentType, editTime, excerpt: excerpt.text, excerptSource: source, ...(excerpt.truncated && { excerptTruncated: true }) }
}

/** Does this candidate talk about the song (not just use the words of its title)? */
export function mentionsSong(c: Candidate, title: string) {
  const s = `${c.title}\n${c.text}`.normalize('NFKC').toLowerCase()
  title = title.normalize('NFKC').toLowerCase()
  if (!title) return false
  if (s.includes(`《${title}》`)) return true
  for (let i = s.indexOf(title); i >= 0; i = s.indexOf(title, i + 1)) {
    // A fragment of another marked title or Latin word does not name this song.
    if (s.lastIndexOf('《', i) > s.lastIndexOf('》', i)) continue
    if ((/^[a-z0-9]/.test(title) && /[a-z0-9]/.test(s.charAt(i - 1))) ||
        (/[a-z0-9]$/.test(title) && /[a-z0-9]/.test(s.charAt(i + title.length)))) continue
    if (/歌|曲|唱|听/.test(s.slice(Math.max(0, i - 15), i + title.length + 15))) return true
  }
  return false
}

export async function pick(label: string, names: string[], candidates: Candidate[], scene = '', media: Media = '', userNote = '', time?: RequestTime, match?: StoryMatch): Promise<PickResult> {
  const matchField = match ? { match } : {}
  const topic = match?.topic ?? label
  const similar = match?.kind === 'similar' ? parseSongName(topic, label) : undefined
  const fallbackQuestion = match?.kind === 'prototype' ? prototypeFallback
    : similar ? `你最早在哪儿听到《${label}》的？` : media ? `你和${label}有什么故事吗？` : `你的${label}有什么故事吗？`
  // The model alone matched "没有人心疼我" to a story about someone saying "你好让人心疼".
  if (media === 'song' && (similar || names.some(n => n.includes(`《${label}》`)))) {
    candidates = candidates.filter(c => mentionsSong(c, similar?.title ?? label))
  }
  if (!candidates.length) {
    return { ...matchField, story: null, note: `这次没找到有人讲过${topic}的故事。`, question: fallbackQuestion, checked: 0 }
  }
  if (!llmLive()) {
    return { ...mockPick(label, names, candidates, match), ...((similar || match?.kind === 'prototype') && { question: fallbackQuestion }), ...matchField }
  }

  const artist = media === 'song' ? names[0]?.match(/^(.+)的《(.+)》$/)?.[1] : undefined
  const ids = new Set(candidates.map((_, i) => 'c' + (i + 1)))
  const r = await chatJson<PickRaw>(config.textModel, pickMessages(label, candidates, scene, media, artist, userNote, match), {
    maxTokens: 1200,
    temperature: 0.3,
    time,
    validate: (x) => {
      if (!Array.isArray(x.verdicts) || x.verdicts.length !== ids.size) return false
      const seen = new Set<string>()
      for (const v of x.verdicts) {
        if (!v || !ids.has(v.id) || seen.has(v.id) || !['E', 'P', 'K', 'F', 'O'].includes(v.type) || typeof v.usable !== 'boolean') return false
        seen.add(v.id)
      }
      if (x.chosen === null) return [x.excerpt, x.note, x.question].every(v => v === undefined || typeof v === 'string')
      return typeof x.chosen === 'string' && ids.has(x.chosen)
        && typeof x.excerpt === 'string' && typeof x.note === 'string' && typeof x.question === 'string'
    },
  })
  const chosenId = typeof r.chosen === 'string' ? r.chosen : ''
  const chosen = chosenId ? candidates[Number(chosenId.slice(1)) - 1] : undefined
  // hold the model to its own verdict: only a first-person, object-central story may be chosen
  const verdict = Array.isArray(r.verdicts) ? r.verdicts.find((v) => v.id === chosenId) : undefined
  const consistent = !!verdict && verdict.usable === true && verdict.type === 'E'
  const note = clip(r.note, 60)
  const asked = clip(r.question, 40)
  const question = match?.kind === 'prototype' ? prototypeQuestion(r, label, topic)
    : similar && (!asked.includes(`《${label}》`) || asked.includes(similar.title) || !/[？?]$/.test(asked))
      ? fallbackQuestion : asked || fallbackQuestion
  if (!chosen || !consistent) {
    if (chosen) console.warn(`[pick] chosen ${chosenId} contradicts its verdict ${JSON.stringify(verdict)}; dropped`)
    return { ...matchField, story: null, note: `这次没找到有人讲过${topic}的亲身经历。`, question, checked: candidates.length }
  }

  // Tried (2026-11-18): forcing the excerpt to contain the object's name by cutting around the first
  // mention. It made cards worse: the model quotes the moving part, the mention is usually in the
  // set-up sentence. Centrality is enforced in the prompt instead.
  const verified = verifyExcerpt(r.excerpt ?? '', chosen.text)
  const rawExcerpt = verified ?? fallbackExcerpt(chosen.text, match ? [similar?.title ?? topic] : [label, ...names])
  const excerpt = trimExcerpt(rawExcerpt)
  const supported = (verified && !excerpt.shortened) || containsEvidence(excerpt.text, r.noteEvidence)
  const finalNote = cleanNote(supported ? note : '', topic)
  const mood = verified && finalNote !== cleanNote('', topic) && r.mood && MOODS.includes(r.mood) ? r.mood : undefined
  return { ...matchField, story: toStory(chosen, excerpt, verified ? 'model' : 'fallback'), note: finalNote,
    ...(mood && { mood }), question, checked: candidates.length }
}

function mockPick(label: string, names: string[], candidates: Candidate[], match?: StoryMatch): PickResult {
  const topic = match?.topic ?? label
  const fixtures = match && fixtureCandidates(topic)
  const labelled = candidates.map(c => ({ c, f: fixtures ? fixtures.find(f => c.id === f.id) : findFixture(c.id) }))
  const usable = labelled.filter((x) => x.f?.label.usable)
  const pool = usable.filter((x) => x.c.author).length ? usable.filter((x) => x.c.author) : usable
  const hit = pool.length ? pickRandom(pool) : null
  if (!hit) return { story: null, note: `（模拟）这次没找到有人讲过${topic}的故事。`, question: `你的${label}有什么故事吗？`, checked: candidates.length }
  const quote = hit.f?.label.quote ? verifyExcerpt(hit.f.label.quote, hit.c.text) : null
  const excerpt = trimExcerpt(quote ?? fallbackExcerpt(hit.c.text, match ? [topic] : [label, ...names]))
  return {
    story: toStory(hit.c, excerpt, quote ? 'model' : 'fallback'),
    note: quote && !excerpt.shortened ? '（模拟）有人把它记了很多年。' : cleanNote('', topic),
    question: `你身边这件${label}，是怎么来的？`,
    checked: candidates.length,
  }
}

// ---------- 4. reply ----------

/** `turns` starts with 刘看山's question and ends with the user's latest line (validated by the route). */
export async function reply(label: string, excerpt: string, turns: ChatTurn[], memory: MemoryItem[], userNote = '', time?: RequestTime, match?: StoryMatch): Promise<ReplyResult> {
  const userTurns = turns.filter((t) => t.by === 'user').length
  if (!llmLive()) {
    const said = turns.filter((t) => t.by === 'user').map((t) => t.text).join('，')
    return { reply: '（模拟）记下了。', ask: userTurns < MAX_USER_TURNS ? `（模拟）后来呢？` : '', memoryNote: clip(said, 40) }
  }
  const r = await chatJson<ReplyResult>(config.textModel, replyMessages(label, excerpt, turns, memory, userNote, match), {
    maxTokens: 300, time,
    validate: x => typeof x.reply === 'string' && !!x.reply.trim() && typeof x.ask === 'string' && typeof x.memoryNote === 'string',
  })
  let ask = userTurns < MAX_USER_TURNS ? clip(r.ask, 40) : ''
  if (ask && !/[？?]$/.test(ask)) ask = '' // a follow-up must be a question; anything else would read as a second reply
  return { reply: clip(r.reply, 100), ask, memoryNote: clip(r.memoryNote, 40) }
}
