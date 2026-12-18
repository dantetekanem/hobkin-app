import { hashLines, lineCount } from '#shared/review/lines.ts'
import type { ReviewFile, ReviewFileContents, ReviewNode, ReviewObservation } from '#shared/review/types.ts'
import { statusOf } from '../graph/kinds.tsx'

/** Point to the case, not a guessed failing assertion. Prefer head over an old range of the same test. */
export function testEvidence(node: ReviewNode, file: ReviewFile, observations: readonly ReviewObservation[] = []) {
  if (node.kind !== 'test' || node.supports?.length || !node.status) return null
  const ranges = node.anchors.filter(anchor => anchor.fileId === file.id)
  const anchor = ranges.find(anchor => anchor.side === 'added') ?? ranges[0]
  if (!anchor) return null
  const { side, startLine, endLine } = anchor
  const at = node.testLine
  const line = side === 'added' && file.path === node.subtitle && at != null && Number.isInteger(at) && startLine <= at && at <= endLine
    ? at : startLine
  const path = side === 'deleted' ? file.oldPath ?? file.path : file.path
  const location = `${path}:${line}${side === 'deleted' ? ' (base)' : ''}`
  const status = statusOf(node)
  const interrupted = node.status === 'not-run' && node.runnerError === true
  const text = interrupted ? 'Suite error · test unverified' : node.status === 'proves-change' ? 'Caught the change' : status.text
  const tone = interrupted ? 'warn' as const : status.tone
  // An expectation belongs to this case and side, not merely to the same file.
  const checks = observations.filter(row => row.node === node.id && row.side === side &&
    row.line >= line && row.line <= anchor.endLine)
  const contrast = checks.find(row => row.contrast)?.contrast
  const expected = contrast ? [contrast] : checks.slice(-2).map(row => row.plain ?? row.text)
  return { anchor, location, interrupted, expected, tag: { side, line, text, tone } }
}

export type TestEvidence = NonNullable<ReturnType<typeof testEvidence>>

/** Source citations name an exact line on one side, not the first hunk of a file. */
export function ruleEvidence(node: ReviewNode, file: ReviewFile, fact: ReviewObservation) {
  if (node.kind === 'test' || fact.node !== node.id) return null
  const anchor = node.anchors.find(range => range.fileId === file.id && range.side === fact.side &&
    range.startLine <= fact.line && fact.line <= range.endLine)
  if (!anchor) return null
  const prior = fact.side === 'deleted'
  const location = prior ? `${file.oldPath ?? file.path}:${fact.line} (base)` : `${file.path}:${fact.line}`
  return { anchor, location, rule: fact.plain ?? fact.text, contrast: fact.contrast,
    tag: { side: fact.side, line: fact.line, text: prior ? 'Before' : 'Now', tone: 'quiet' as const } }
}

/** A refreshed review may reuse the file id with different bytes. Never tag an adjacent case instead. */
export function matchesTest(file: ReviewFileContents, { anchor }: Pick<TestEvidence, 'anchor'>): boolean {
  const text = anchor.side === 'added' ? file.head : file.base
  return file.fileId === anchor.fileId && !file.binary && text != null && anchor.endLine <= lineCount(text) &&
    hashLines(text, anchor.startLine, anchor.endLine) === anchor.hash
}
