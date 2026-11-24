import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Candidate } from '../shared/types.ts'

// Mock mode only (no ZHIHU_ACCESS_SECRET). data/fixtures.json is built from research
// samples by scripts/build_fixtures.py and is never deployed.

export interface FixtureCandidate extends Candidate {
  live: boolean
  label: { usable: boolean; type: string; role: string; quote: string | null }
}

let cached: Record<string, FixtureCandidate[]> | null = null

export function fixtures(): Record<string, FixtureCandidate[]> {
  if (cached) return cached
  const p = resolve(process.cwd(), 'data/fixtures.json')
  cached = existsSync(p) ? (JSON.parse(readFileSync(p, 'utf-8')).objects as Record<string, FixtureCandidate[]>) : {}
  return cached
}

export const fixtureObjects = () => Object.keys(fixtures())

/** Candidates the live pipeline would have seen (the two query patterns we actually use). */
export function fixtureCandidates(name: string): FixtureCandidate[] {
  return (fixtures()[name] ?? []).filter((c) => c.live)
}

export function findFixture(id: string): FixtureCandidate | undefined {
  for (const list of Object.values(fixtures())) {
    const c = list.find((x) => x.id === id)
    if (c) return c
  }
  return undefined
}
