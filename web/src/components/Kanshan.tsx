export type Mood = 'idle' | 'hello' | 'computer' | 'sway' | 'sleepy' | 'ball'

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
