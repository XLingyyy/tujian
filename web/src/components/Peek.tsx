import { useEffect, useState } from 'react'
import { Icon } from './Art.tsx'

const ROWS = 3
const short = (t: string) => (t.length > 28 ? `${t.slice(0, 27)}…` : t)

/** While the model reads the candidates, flick through their real Zhihu titles; stop on the chosen one. */
export function Peek({ titles, chosen }: { titles: string[]; chosen: string }) {
  const [i, setI] = useState(0)
  const rolls = titles.length > ROWS // with 1-3 titles show each once and stand still (never "A, A, A")
  useEffect(() => {
    if (chosen || !rolls) return
    const t = setInterval(() => setI((x) => x + 1), 700)
    return () => clearInterval(t)
  }, [chosen, rolls])
  if (!titles.length) return null
  if (chosen) {
    return (
      <div className="peek found" aria-live="polite">
        <p className="peek-tick">
          <Icon name="check" />
          就是这一段
        </p>
        <p className="peek-chosen">{short(chosen)}</p>
      </div>
    )
  }
  const rows = rolls ? [...Array(ROWS).keys()].map((k) => titles[(i + k) % titles.length]) : titles
  const reading = rolls ? 1 : -1
  return (
    <div className="peek" aria-hidden="true">
      <p className="peek-head">
        <Icon name="book" />
        正在读知乎上的问题……
      </p>
      <ul key={rolls ? i : 'still'} className={rolls ? 'peek-roll' : ''}>
        {rows.map((t, k) => (
          <li key={k} className={k === reading ? 'reading' : ''}>
            <i />
            <span>{short(t)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
