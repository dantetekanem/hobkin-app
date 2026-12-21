import type { ReviewExperiment } from './types.ts'

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const hiddenOrBreak = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value.length > max || hiddenOrBreak.test(value) || value.includes('`')) return
  return value.trim().replace(/\s+/gu, ' ') || undefined
}

export function reviewLocation(value: unknown): ReviewExperiment['base'] | undefined {
  if (!record(value)) return
  const { path, line } = value
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) return
  if (typeof path !== 'string' || path.length > 1024 || hiddenOrBreak.test(path) || /[:\\]/.test(path)) return
  if (path.split('/').some(part => !part || part.trim() !== part || part === '.' || part === '..')) return
  return { path, line }
}

/** Read only display data from an answer or saved words. The host must match both references to captured changes. */
export function readExperiment(raw: unknown): ReviewExperiment | undefined {
  if (!record(raw) || !Array.isArray(raw.choices) || raw.choices.length < 2 || raw.choices.length > 3) return
  const question = text(raw.question, 160)
  const why = text(raw.why, 240)
  const base = reviewLocation(raw.base)
  const head = reviewLocation(raw.head)
  if (!question || !why || !base || !head) return

  const choices: ReviewExperiment['choices'] = []
  for (const choice of raw.choices) {
    if (!record(choice)) return
    const input = text(choice.input, 80)
    const before = text(choice.before, 160)
    const after = text(choice.after, 160)
    if (!input || !before || !after || choices.some(existing => existing.input === input)) return
    choices.push({ input, before, after })
  }
  if (!choices.some(({ before, after }) => before !== after)) return
  return { question, choices, why, base, head }
}
