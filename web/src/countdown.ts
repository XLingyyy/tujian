import { useEffect, useState } from 'react'

/** Whole seconds left until `until` (ms epoch), re-rendering once a second while it runs; 0 when unset or past. */
export function useCountdown(until?: number) {
  const left = () => (until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0)
  const [s, setS] = useState(left)
  useEffect(() => {
    setS(left())
    if (!until || until <= Date.now()) return
    const t = setInterval(() => {
      const n = left()
      setS(n)
      if (!n) clearInterval(t)
    }, 1000)
    return () => clearInterval(t)
  }, [until]) // eslint-disable-line react-hooks/exhaustive-deps
  return s
}
