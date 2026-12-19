import { cases, type ReviewCase } from './review-cases.ts'

export { cases }

export interface CaseProbe {
  node: string
  case: string
  check: string
}

const MAX_PROBES = 3
const CHAR_BUDGET = 100_000
const bySignal = new Map<string, { example: ReviewCase; bit: number }[]>()
for (const example of cases) {
  example.signals.forEach((group, index) => {
    for (const word of group) {
      const entries = bySignal.get(word) ?? []
      entries.push({ example, bit: 1 << index })
      bySignal.set(word, entries)
    }
  })
}

/** Two different signals in the same changed excerpt suggest a question, not a conclusion.
 * No PR prose, historical decisions or fetched text. Use only what the reviewer can see. */
export function caseProbes(parts: readonly { id: string; code?: string }[]): CaseProbe[] {
  const result: CaseProbe[] = []
  const used = new Set<ReviewCase>()
  let remaining = CHAR_BUDGET
  for (const { id, code } of parts) {
    if (!code || id.length > 100) continue
    if (remaining <= 0) break
    const excerpt = code.slice(0, remaining)
    remaining -= excerpt.length
    const hits = new Map<ReviewCase, number>()
    for (const line of excerpt.split('\n')) {
      if (!/^[+-]/.test(line) || /^[+-]\s*(?:\/\/|\/\*|\* |# |-- )/.test(line)) continue
      for (const token of line.match(/[a-zA-Z0-9]+|~/g) ?? []) {
        const words = token.split(/(?<=[a-z0-9])(?=[A-Z])/)
        if (words.length > 1) words.push(token)
        for (const word of words) {
          for (const { example, bit } of bySignal.get(word.toLowerCase()) ?? []) {
            if (used.has(example)) continue
            const mask = (hits.get(example) ?? 0) | bit
            hits.set(example, mask)
            if (mask !== 3) continue
            result.push({ node: id, case: example.id, check: example.check })
            used.add(example)
            if (result.length === MAX_PROBES) return result
          }
        }
      }
    }
  }
  return result
}
