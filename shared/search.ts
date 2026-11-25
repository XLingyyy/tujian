// The tiered search controller's rules, shared by the page (web/src/components/ScanFlow.tsx) and the evals
// (scripts/eval-scan.ts) so both stop, continue and step back the same way (复核 R01, 2026-11-25). Dependency-free.
import type { SearchMeta } from './types.ts'

/**
 * Batches a scan runs on its own in each layer before it stops and offers 「继续找找」. After the exact layer's batches
 * the search steps back even if that layer has more (user's call 2026-11-25: the card says it stepped back, so this
 * claims nothing false); 「继续找找」 then goes on with the exact layer first.
 */
export const AUTO_BATCHES = { exact: 2, wider: 1 } as const
/** Batches one 「继续找找」 press may run (it may finish the exact layer and step back within them). */
export const CONTINUE_BATCHES = 2
/** Hard cap per layer, automatic and user-triggered together: no endless searching. */
export const MAX_LAYER_BATCHES = 6

/**
 * The names to send next for more of the same layer; [] = this layer has been searched through.
 * `sent` = the names the request carried. A server before 2026-11-25 gives no `continueNames`: derive them the old way
 * (it cannot tell about a song's bare title, so that case stays as before).
 */
export function continueNames(meta: SearchMeta | undefined, sent: string[]): string[] {
  if (!meta) return []
  if (Array.isArray(meta.continueNames)) return meta.continueNames
  const untried = sent.filter((n) => !meta.attemptedNames.includes(n))
  return meta.partial || meta.hasUndelivered ? [...new Set([...meta.attemptedNames, ...untried])] : untried
}
