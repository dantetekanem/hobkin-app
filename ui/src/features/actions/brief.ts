import { factsOf } from '../questions/card.ts'
import { clockTime, dayLabel, timeOf } from '../reports/time.ts'
import type { AnswerTo, WaitingRow } from './items.ts'

const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

/** A saved pair says “Do these two”; its answer target says what a yes actually does to each branch. */
function pairCall(target: AnswerTo | null | undefined): string | null {
  if (target?.kind !== 'pair' || !Array.isArray(target.rows) || ![1, 2].includes(target.rows.length)) return null
  const moves: { slug: string; step: 'land' | 'review' | 'rebase' }[] = []
  for (const row of target.rows) {
    if (typeof row?.slug !== 'string' || !row.slug.trim() || !['land', 'review', 'rebase'].includes(row.step)) return null
    moves.push({ slug: flat(row.slug), step: row.step })
  }
  const phrase = (step: typeof moves[number]['step'], object: string) => step === 'land' ? `merge ${object} locally` : `${step} ${object}`
  const [a, b] = moves
  if (!a) return null
  const sameProject = a.slug === b?.slug
  const call = !b ? phrase(a.step, `the ${a.slug} branch`)
    : sameProject && a.step === b.step ? phrase(a.step, `both ${a.slug} branches`)
    : `${phrase(a.step, `${sameProject ? 'one' : 'the'} ${a.slug} branch`)} and ${phrase(b.step, sameProject ? 'the other' : `the ${b.slug} branch`)}`
  return `${call[0]!.toUpperCase()}${call.slice(1)}?`
}

/** The list reserves this line for real stakes; the full card also says when a choice can be undone. */
export function decisionFacts(row: WaitingRow, now: number, view: 'list' | 'detail'): string[] {
  const q = row.question
  const facts = factsOf(view === 'list' && q.reversible === true ? { ...q, reversible: undefined } : q, now)
  const due = timeOf(row.item?.deadline)
  if (due !== null && due !== timeOf(q.defaultsAt)) facts.push(`Deadline: ${dayLabel(due, now)}, ${clockTime(due)}`)
  return facts
}

/** Use the filed ask before its (sometimes clipped) status summary. Don't turn a suggested answer into the question. */
export function decisionBrief(row: WaitingRow): { call: string; reason: string | null; risk: string | null } {
  const title = flat(row.summary)
  const original = row.item?.question ?? row.question.question
  const lines = original.split('\n').map(flat).filter(Boolean)
  // Keep inline subjects (“The job ran clean. Should it run unattended?”), but not notes after the ask.
  const ask = lines.filter(line => !/^(?:Risk|Undo):/i.test(line)).map(line => line.match(/^.*\?(?=\s|$)/u)?.[0]).find(Boolean)
  const mergeOffer = row.branch && title && row.question.choices.some(choice => choice.value === 'merge')
  const fallback = mergeOffer ? `Merge “${title}”?` : title || lines[0] || 'Your decision'
  // A filed to-do has a dedicated action title; its detail can quote questions that aren't the user's call.
  const authoredTitle = title && (row.item?.answerTo?.kind === 'action' || title.endsWith('?'))
  const call = authoredTitle ? title : ask ?? pairCall(row.item?.answerTo) ?? fallback
  const risk = lines.find(line => /^Risk:\s*\S/i.test(line))?.replace(/^Risk:\s*/i, '') ?? null
  return { call, reason: row.item?.why?.trim() || row.question.why?.trim() || null, risk }
}
