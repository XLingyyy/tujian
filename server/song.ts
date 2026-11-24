/** A qualified song query used by identify, search and pick. Never truncate it into a different work. */
export function parseSongName(value: unknown, differentFrom?: string) {
  if (typeof value !== 'string') return
  const name = value.trim()
  const parts = /^([^《》\r\n]{1,20})的《([^《》\r\n]{1,60})》$/.exec(name)
  if (!parts) return
  const [, artist, title] = parts
  if ([artist, title].some(s => s !== s.trim() || /^(?:未知|不详|佚名|歌手|歌名|某歌手|未知歌手|null|unknown)$/i.test(s))) return
  const key = (s: string) => s.normalize('NFKC').toLowerCase()
    .replace(/\s*\((?:live|remix|acoustic|现场版?|翻唱版?|伴奏版?|重制版)\)\s*$/i, '').replace(/[\s《》]/g, '')
  if (differentFrom && key(title) === key(differentFrom)) return
  return { name, artist, title }
}

const comparisonText = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')

interface TakeContext {
  takeLyric?: unknown
  scene?: unknown
  remark?: unknown
}

function echoesSong(take: string, title: string, { takeLyric, scene, remark }: TakeContext) {
  const text = comparisonText(take)
  const name = comparisonText(title)
  if (name && text.includes(name)) return true

  const lyrics = typeof takeLyric === 'string' ? [comparisonText(takeLyric)] : []
  for (const field of [scene, remark]) {
    if (typeof field !== 'string') continue
    for (const quote of field.matchAll(/“[^”]+”|「[^」]+」|『[^』]+』|‘[^’]+’|"[^"]+"|'[^']+'|歌词[：:]\s*([^“「『‘"'，。！？；\n]+)/gu)) {
      lyrics.push(comparisonText(quote[1] ?? quote[0]))
    }
  }
  // Six consecutive code points must come from the same quotation, never across two captions.
  const chars = [...text]
  for (let i = 0; i + 6 <= chars.length; i++) {
    const part = chars.slice(i, i + 6).join('')
    if (lyrics.some(line => line.includes(part))) return true
  }
  return false
}

/** Keep one short impression in 刘看山's own words. */
export function cleanSongTake(raw: unknown, title: string, context: TakeContext) {
  if (typeof raw !== 'string') return
  const s = raw.trim()
  if (!/\p{L}/u.test(s) || [...s].length > 40 || /[\r\n？?]|[。！？!?].+|^(?:无|不确定|不知道|null|none)[。.]?$/i.test(s)) return
  const listeningHistory = /听过|(?:我|看山).{0,6}(?:听了|听完|听着|听这首|单曲循环)/
  const songFacts = /(?:19|20)\d{2}|[〇零一二两三四五六七八九]{4}年|专辑|发行|发售|发布|推出|创作背景|创作于|灵感来源|写给|作词|作曲|主题曲|片[头尾]曲|销量|获奖|得奖|拿奖|荣获|金曲奖|排行榜|播放量|登顶/
  if (listeningHistory.test(s) || songFacts.test(s) || echoesSong(s, title, context)) return
  return s
}
