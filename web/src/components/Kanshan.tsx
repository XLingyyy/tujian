import type { Mood as StoryMood } from '../../../shared/types.ts'

export type Mood = 'idle' | 'hello' | 'computer' | 'sway' | 'sleepy' | 'ball'

/** 刘看山 reads the room: playful with a funny story, still with a sad one (never the ball next to a loss). */
export function poseFor(mood: StoryMood | undefined, fallback: Mood): Mood {
  switch (mood) {
    case '好笑':
    case '得意':
    case '热闹':
      return 'ball'
    case '暖':
    case '心动':
      return 'hello'
    case '紧张':
      return 'sway'
    case '平常':
    case '想念':
    case '遗憾':
    case '难过':
    case '心疼':
      return 'idle'
    default:
      return fallback
  }
}

/** 刘看山 + speech bubble. Official IP assets (competition use only). */
export function Kanshan({ mood, say, size = 88 }: { mood: Mood; say?: string; size?: number }) {
  return (
    <div className="kanshan">
      {/* animated WebP is ~1/5 of the GIF (scripts/kanshan_webp.py); GIF only for very old webviews */}
      <picture>
        <source srcSet={`${import.meta.env.BASE_URL}kanshan/${mood}.webp`} type="image/webp" />
        <img src={`${import.meta.env.BASE_URL}kanshan/${mood}.gif`} width={size} height={size} alt="刘看山" draggable={false} />
      </picture>
      {say ? (
        <p className="bubble" aria-live="polite">
          {say}
        </p>
      ) : null}
    </div>
  )
}
