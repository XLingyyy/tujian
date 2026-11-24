import { ApiError } from './errors.ts'

/** Process-local counts. Each caller reserves immediately before issuing the actual request. */
export class AttemptBudget {
  private hits: number[] = []
  private day = -1
  private used = 0
  constructor(private windowMs: number, private burst: number, private daily: number) {}

  take() {
    const now = Date.now()
    const dayMs = 86_400_000
    const beijing = now + 8 * 3_600_000
    const day = Math.floor(beijing / dayMs)
    if (day !== this.day) {
      this.day = day
      this.used = 0
    }
    if (this.daily && this.used >= this.daily) {
      throw new ApiError('budget_exhausted', Math.ceil((dayMs - beijing % dayMs) / 1000), '今天的查找额度已用完，仍可翻看图鉴。')
    }
    this.hits = this.hits.filter(t => t > now - this.windowMs)
    if (this.hits.length >= this.burst) {
      throw new ApiError('rate_limited', Math.ceil((this.hits[0] + this.windowMs - now) / 1000))
    }
    this.hits.push(now)
    this.used++
  }
}

export class IpLimiter {
  private hits = new Map<string, number[]>()
  private nextSweep = 0
  constructor(private windowMs: number, private limit: number) {}

  take(ip: string) {
    const now = Date.now()
    const cutoff = now - this.windowMs
    if (now >= this.nextSweep) {
      for (const [key, times] of this.hits) if (times[times.length - 1] <= cutoff) this.hits.delete(key)
      this.nextSweep = now + this.windowMs
    }
    const times = (this.hits.get(ip) ?? []).filter(t => t > cutoff)
    if (times.length >= this.limit) throw new ApiError('rate_limited', Math.ceil((times[0] - cutoff) / 1000))
    times.push(now)
    this.hits.set(ip, times)
  }
}
