import type { ReviewNode, ReviewObservation } from '#shared/review/types.ts'

export function quotedInput(title: string) {
  return title.match(/["“`]([^"”`]{1,60})["”`]/)?.[1]
}

/** Use the same head span the test link actually opens. Don't pick between two inputs by position. */
export function exampleQuestion(node: ReviewNode, facts: readonly ReviewObservation[], trigger?: string) {
  const anchor = node.anchors.find(a => a.side === 'added')
  if (!anchor || node.anchors.some(a => a.fileId !== anchor.fileId)) return
  const questions = facts.filter(fact => fact.side === 'added' && fact.line >= anchor.startLine && fact.line <= anchor.endLine &&
    fact.question && (!trigger || fact.question.quoted === trigger))
  return questions.length === 1 ? questions[0]!.question?.text : undefined
}
