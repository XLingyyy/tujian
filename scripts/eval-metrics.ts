import type { Mood, PickResult } from '../shared/types.ts'

// Call only for a returned card. Every rate below uses delivered cards as its denominator.
export function cardMetrics(result: PickResult, label: string, continuous: boolean) {
  return {
    neutral: result.note === `有人这样记得${result.match?.topic ?? label}。`,
    mood: result.mood,
    excerptTruncated: result.story?.excerptTruncated === true,
    continuous,
  }
}

export function summarizeCards(cards: { neutral?: boolean; mood?: Mood; excerptTruncated?: boolean; continuous?: boolean }[]) {
  const count = (key: 'neutral' | 'excerptTruncated' | 'continuous') => {
    const n = cards.filter(c => c[key]).length
    return cards.length ? `${n}/${cards.length} (${(100 * n / cards.length).toFixed(1)}%)` : '0/0 (n/a)'
  }
  const moods: Record<string, number> = {}
  for (const c of cards) {
    const name = c.mood ?? '缺省'
    moods[name] = (moods[name] ?? 0) + 1
  }
  console.log(`中性读后感 ${count('neutral')}  excerptTruncated ${count('excerptTruncated')}  连续原文 ${count('continuous')}  mood ${JSON.stringify(moods)}`)
}
