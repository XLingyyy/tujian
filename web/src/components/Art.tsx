import { useId } from 'react'
import type { rarity } from '../store.ts'

// The "letters from strangers" look (research/design/, direction B): drawn as inline SVG so it stays sharp,
// follows the colour tokens (currentColor) and costs a few KB instead of texture images.

type P = [number, number]
const at = (a: P, c: P, b: P, t: number): P => [
  (1 - t) ** 2 * a[0] + 2 * (1 - t) * t * c[0] + t * t * b[0],
  (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * c[1] + t * t * b[1],
]
const slope = (a: P, c: P, b: P, t: number) =>
  (Math.atan2(2 * (1 - t) * (c[1] - a[1]) + 2 * t * (b[1] - c[1]), 2 * (1 - t) * (c[0] - a[0]) + 2 * t * (b[0] - c[0])) * 180) / Math.PI

/** Leaves along a curved stem (quadratic a → c → b): alternating for a sprig, in pairs for a laurel. */
function Stem({ a, c, b, n, len, wid, spread, pairs = false, w = 1.4 }: { a: P; c: P; b: P; n: number; len: number; wid: number; spread: number; pairs?: boolean; w?: number }) {
  const leaves = []
  for (let i = 0; i < n; i++) {
    const t = 0.12 + (0.84 * i) / (n - 1)
    const [x, y] = at(a, c, b, t)
    const ang = slope(a, c, b, t)
    const sides = pairs ? [-1, 1] : [i % 2 ? 1 : -1]
    for (const s of sides)
      leaves.push(<ellipse key={`${i}${s}`} cx={len / 2} cy={0} rx={len / 2} ry={wid / 2} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(ang + s * spread).toFixed(1)})`} />)
  }
  const [tx, ty] = b
  leaves.push(<ellipse key="tip" cx={len / 2} cy={0} rx={len / 2} ry={wid / 2} transform={`translate(${tx} ${ty}) rotate(${slope(a, c, b, 1).toFixed(1)})`} />)
  return (
    <>
      <path d={`M${a} Q${c} ${b}`} fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" />
      {leaves}
    </>
  )
}

export function Sprig({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 120 120" fill="currentColor" aria-hidden="true">
      <Stem a={[6, 116]} c={[34, 44]} b={[106, 12]} n={9} len={19} wid={7.5} spread={44} w={1.6} />
    </svg>
  )
}

/** A laurel: both halves make a wreath (the gold stamp), one half flanks a number. */
export function Laurel({ className, half }: { className?: string; half?: 'left' | 'right' }) {
  const side = <Stem a={[50, 94]} c={[4, 80]} b={[18, 18]} n={7} len={12} wid={5} spread={36} pairs />
  if (half)
    return (
      <svg className={className} viewBox="0 10 52 88" fill="currentColor" aria-hidden="true">
        <g transform={half === 'right' ? 'translate(52 0) scale(-1 1)' : undefined}>{side}</g>
      </svg>
    )
  return (
    <svg className={className} viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
      {side}
      <g transform="translate(100 0) scale(-1 1)">{side}</g>
    </svg>
  )
}

/** Postmark cancellation lines. */
export function Waves({ className, rows = 4, width = 64 }: { className?: string; rows?: number; width?: number }) {
  const d = Array.from({ length: rows }, (_, r) => `M0 ${4 + r * 6}${' q2 -3 4 0 t4 0'.repeat(width / 8)}`).join(' ')
  return (
    <svg className={className} viewBox={`0 0 ${width} ${rows * 6 + 2}`} fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

export function Postmark({ lines, className }: { lines: [string, string, string]; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true">
      <g fill="none" stroke="currentColor">
        <circle cx="32" cy="32" r="29.5" strokeWidth="1.6" />
        <circle cx="32" cy="32" r="26" strokeWidth=".6" />
        <path d="M11 27.5h42M11 39h42" strokeWidth=".6" />
      </g>
      <g fill="currentColor" textAnchor="middle" fontFamily="Baskerville, 'Times New Roman', serif">
        <text x="32" y="23.5" fontSize="8.4">
          {lines[0]}
        </text>
        <text x="32" y="36" fontSize="7.6">
          {lines[1]}
        </text>
        <text x="32" y="48" fontSize="7.8" style={{ fontFamily: 'var(--serif)' }}>
          {lines[2]}
        </text>
      </g>
    </svg>
  )
}

export function WaxSeal({ className }: { className?: string }) {
  const id = `wax${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const edge = Array.from({ length: 44 }, (_, i) => {
    const t = (i / 44) * Math.PI * 2
    const r = 22.6 + 1.5 * Math.sin(5 * t + 0.6) + 0.8 * Math.sin(11 * t)
    return `${(25 + r * Math.cos(t)).toFixed(1)},${(25 + r * Math.sin(t)).toFixed(1)}`
  }).join(' ')
  return (
    <svg className={className} viewBox="0 0 50 50" aria-hidden="true">
      <defs>
        <radialGradient id={id} cx="36%" cy="30%" r="78%">
          <stop offset="0" stopColor="#f6dd94" />
          <stop offset=".5" stopColor="#d6a548" />
          <stop offset="1" stopColor="#a06f25" />
        </radialGradient>
      </defs>
      <polygon points={edge} fill={`url(#${id})`} />
      <circle cx="25" cy="25" r="15.5" fill="none" stroke="#8d611f" strokeOpacity=".5" strokeWidth="1.3" />
      <circle cx="25" cy="25" r="14" fill="none" stroke="#fbe6ae" strokeOpacity=".45" strokeWidth=".8" />
      <path d="M15.5 31.5 22 21.5l3.6 5 3-4.2 6.4 9.2z" fill="#93661f" fillOpacity=".75" />
    </svg>
  )
}

/** The envelope flap: a V striped like airmail, meeting at the wax seal. */
export function Flap({ className, folds = true }: { className?: string; folds?: boolean }) {
  const v = 'M0 0 L50 62 L100 0'
  return (
    <svg className={className} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {folds ? <path d="M0 100 L41 66 M100 100 L59 66" fill="none" stroke="currentColor" strokeOpacity=".16" strokeWidth="1" vectorEffect="non-scaling-stroke" /> : null}
      <path d={v} fill="none" style={{ stroke: 'var(--air-red)' }} strokeWidth="3.2" strokeDasharray="7 7" vectorEffect="non-scaling-stroke" />
      <path d={v} fill="none" style={{ stroke: 'var(--air-blue)' }} strokeWidth="3.2" strokeDasharray="7 7" strokeDashoffset="7" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/* ---------- stamps: the rarity, as a postage stamp ---------- */

function Motif({ tier }: { tier: string }) {
  if (tier === 'gold') return <Laurel className="motif" />
  if (tier === 'green')
    return (
      <svg className="motif" viewBox="0 0 40 32" fill="currentColor" aria-hidden="true">
        <circle cx="20" cy="12" r="8" />
        <circle cx="13" cy="16" r="6" />
        <circle cx="27" cy="16" r="6" />
        <rect x="19" y="17" width="2.2" height="11" />
        <rect x="8" y="28" width="24" height="1.2" />
      </svg>
    )
  if (tier === 'blue')
    return (
      <svg className="motif" viewBox="0 0 40 32" fill="currentColor" aria-hidden="true">
        <circle cx="31" cy="8" r="3" fillOpacity=".55" />
        <path d="M2 29 13 12l6 8 7-12 12 21z" />
        <path d="M26 8l-3.4 5.8 2.2-1 2 1.6 2-1.6 1.2.8z" fill="#fff" fillOpacity=".85" />
      </svg>
    )
  return (
    <svg className="motif" viewBox="8 6 104 104" fill="currentColor" aria-hidden="true">
      <Stem a={[18, 104]} c={[40, 50]} b={[100, 16]} n={7} len={22} wid={9} spread={46} w={3} />
    </svg>
  )
}

type Rarity = ReturnType<typeof rarity>

/** lg: on the card (motif, name, votes) · md: a row on the home page (name, votes) · sm: a tile corner (motif). */
export function Stamp({ r, votes, size, className = '' }: { r: Rarity; votes: number; size: 'lg' | 'md' | 'sm'; className?: string }) {
  const gold = r.key === 'gold'
  return (
    <span className={`stamp stamp-${size} stamp-${r.key} ${className}`} aria-label={r.tier}>
      <span className="stamp-face">
        {gold ? (
          <>
            <Motif tier="gold" />
            {size !== 'sm' ? (
              <span className="stamp-name">
                未被
                <br />
                发现
              </span>
            ) : null}
            {size === 'lg' ? <span className="stamp-sub">首日封</span> : null}
          </>
        ) : (
          <>
            {size !== 'md' ? <Motif tier={r.key} /> : null}
            {size === 'lg' ? <span className="stamp-name">{r.tier}</span> : null}
            {size === 'md' ? (
              <span className="stamp-name">
                {r.tier.slice(0, 2)}
                <br />
                {r.tier.slice(2)}
              </span>
            ) : null}
            {size !== 'sm' ? <span className="stamp-sub">· {votes} 赞 ·</span> : null}
          </>
        )}
      </span>
    </span>
  )
}

/* ---------- icons (24px grid, stroke) ---------- */

const icons = {
  camera: (
    <>
      <path d="M4 8h3l1.6-2.2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13.2" r="3.6" />
    </>
  ),
  picture: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="8.5" cy="10" r="1.5" />
      <path d="m4 17.5 5-5 4 4 3-3 4.5 4.5" />
    </>
  ),
  envelope: (
    <>
      <rect x="3" y="6" width="18" height="12.5" rx="1.5" />
      <path d="m3.5 7 8.5 6.6L20.5 7" />
    </>
  ),
  book: (
    <>
      <path d="M3.5 6c3-1.2 5.8-1.2 8.5.8 2.7-2 5.5-2 8.5-.8v12.5c-3-1.2-5.8-1.2-8.5.8-2.7-2-5.5-2-8.5-.8z" />
      <path d="M12 6.8v12.5" />
    </>
  ),
  thumb: (
    <>
      <path d="M7 10.5V20H4v-9.5z" />
      <path d="m7 10.5 3.8-6.3c1.4 0 2.4 1 2.1 2.5l-.7 3.8h5.3a2 2 0 0 1 2 2.3l-1.1 5.6a2 2 0 0 1-2 1.6H7" />
    </>
  ),
  check: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.4 2.8 2.8 5.4-5.6" />
    </>
  ),
  left: <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />,
  right: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  sparkle: <path d="M12 3.5c.6 4 2.6 6 6.5 6.5-3.9.5-5.9 2.5-6.5 6.5-.6-4-2.6-6-6.5-6.5 3.9-.5 5.9-2.5 6.5-6.5z" />,
  feather: (
    <>
      <path d="M19 5c-7 0-12 5-13 13" />
      <path d="M19 5c0 6-4 10.5-10.5 11M9.5 10.5l4.5 1" />
    </>
  ),
  leaf: (
    <>
      <path d="M5 19C5 11 10 6 19 5c0 9-5 14-14 14z" />
      <path d="m5 19 8-8" />
    </>
  ),
  trend: (
    <>
      <path d="m3.5 17 5-6 4 3 6.5-8" />
      <path d="M15.5 6H19v3.5" />
    </>
  ),
}

export type IconName = keyof typeof icons

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg className={`icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icons[name]}
    </svg>
  )
}

/** The small icon in front of each rarity's line on the card. */
export const tierIcon: Record<string, IconName> = { gold: 'sparkle', plain: 'feather', green: 'leaf', blue: 'trend' }

export const pad3 = (n: number) => String(n).padStart(3, '0')
export const dateOf = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}
