/**
 * Where code leads along the review's wires: the lines of a part that call, use or render a part it is wired to, for
 * the code panel and the code view to draw darker, with the part they lead to named in yellow. Pure.
 */
import type { EdgeKind, ReviewEdge, ReviewNode } from '#shared/review/types.ts'
import type { LineLink } from './DiffView.tsx'

/** Which end of a wire holds the line that reaches the other: the caller's. A wire of who calls a part is read backwards. */
const CALLER_END: Partial<Record<EdgeKind, 'from' | 'to'>> = { calls: 'from', uses: 'from', renders: 'from', exercises: 'from', 'called-by': 'to' }

/** The name a part is called by in code: the last word of its title, so `Payments.charge` is called as `charge`. */
const calledAs = (title: string) => title.replace(/\(\)$/, '').split(/[.#:\s]+/).filter(Boolean).at(-1) ?? ''

/**
 * The lines of the part shown, at head, that reach a part it is wired to: where it calls, uses or renders that part by
 * name, each labelled with the parts it reaches. Only the part's own lines at head are read: a removed line reaches
 * nothing now.
 */
export function connectedLines(node: ReviewNode, fileId: string, head: string | null, edges: readonly ReviewEdge[], nodeOf: ReadonlyMap<string, ReviewNode>): LineLink[] {
  const ranges = node.anchors.filter((anchor) => anchor.fileId === fileId && anchor.side === 'added')
  if (head == null || ranges.length === 0) return []
  const lines = head.split('\n')
  const reached = new Map<number, string[]>()
  for (const edge of edges) {
    const end = CALLER_END[edge.kind]
    if (!end || (end === 'from' ? edge.from : edge.to) !== node.id) continue
    const other = nodeOf.get(end === 'from' ? edge.to : edge.from)
    if (!other || other.id === node.id) continue

    const name = calledAs(other.title)
    if (!/^[A-Za-z_$][\w$]+$/.test(name)) continue
    const escaped = name.replaceAll('$', '\\$')
    const pattern = edge.kind === 'renders' ? new RegExp(`<${escaped}(?![\\w$])`) : new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`)

    for (const range of ranges) {
      for (let line = range.startLine; line <= range.endLine; line += 1) {
        if (!pattern.test(lines[line - 1] ?? '')) continue
        const names = reached.get(line) ?? []
        if (!names.includes(other.title)) reached.set(line, [...names, other.title])
      }
    }
  }

  const inOrder = [...reached].sort(([a], [b]) => a - b)
  return inOrder.map(([line, names]) => ({
    side: 'added',
    startLine: line,
    endLine: line,
    label: `→ ${names.join(', ')}`,
  }))
}
