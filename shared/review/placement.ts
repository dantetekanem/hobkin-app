/**
 * Where each comment goes on a pull request. The user, 2026-12-04: comments added to a review "are designed to be
 * published to a third party ... this should never fail or return a 0". A code host takes a comment on a line only when
 * its own diff of the pull request shows that line, and refuses the whole review for one that is not, so every comment
 * is placed on a line the host shows before anything is sent: its own lines when the host shows them; else where the
 * placing agent says it belongs, having read the comment and the code; else by rule, on the first changed line the host
 * shows of the part it is about. The rule never guesses: a comment on lines the host does not show, or on lines that no
 * longer hold what it was written on, has no place by rule. Only a comment the agent could not place and the rule has no
 * place for goes in the review's words, with what it is about. Pure.
 */
import type { Note } from './notes.ts'
import type { Review, ReviewNode } from './types.ts'

/** A side of a pull request's diff as code hosts name it: `RIGHT` the change's head, `LEFT` where it starts. */
export type HostSide = 'LEFT' | 'RIGHT'

/** The lines of one file a code host shows in its diff, by side, with the changed ones apart. */
export interface ShownLines {
  RIGHT: Set<number>
  LEFT: Set<number>
  added: Set<number>
  removed: Set<number>
}

/** The lines a code host takes comments on, by file path: those its diff of the pull request shows. */
export type Commentable = ReadonlyMap<string, ShownLines>

/** A line, or lines of one hunk ending at `line`, on a code host. */
export interface HostPlace {
  path: string
  side: HostSide
  line: number
  start_line?: number
}

/** Where a comment goes, and the words it goes with when the placing agent gave them. `by` says who moved it there. */
export interface PlacedComment {
  place: HostPlace
  body?: string
  by?: 'agent' | 'rule'
}

/** The lines a unified diff's hunks show: context lines on both sides, added lines on the right, removed on the left. */
export function patchLines(patch: string): ShownLines {
  const shown: ShownLines = { RIGHT: new Set(), LEFT: new Set(), added: new Set(), removed: new Set() }
  let left = 0
  let right = 0
  let inHunk = false
  for (const line of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      left = Number(header[1])
      right = Number(header[2])
      inHunk = true
    } else if (!inHunk) continue
    else if (line.startsWith('+')) {
      shown.RIGHT.add(right)
      shown.added.add(right++)
    } else if (line.startsWith('-')) {
      shown.LEFT.add(left)
      shown.removed.add(left++)
    } else if (line.startsWith(' ')) {
      shown.RIGHT.add(right++)
      shown.LEFT.add(left++)
    }
  }
  return shown
}

/** Whether the host shows every line of a place, so it takes a comment there. */
export function takes(commentable: Commentable, place: HostPlace): boolean {
  const shown = commentable.get(place.path)?.[place.side]
  if (!shown || (place.start_line != null && place.start_line > place.line)) return false
  for (let line = place.start_line ?? place.line; line <= place.line; line += 1) if (!shown.has(line)) return false
  return true
}

/** How close to a part a place is: on a line it changed, or on a line of it the host shows. */
const CLOSENESS = ['changed', 'shown'] as const
type Closeness = (typeof CLOSENESS)[number]

interface PlacementIndex {
  filePathById: Map<string, string>
  nodeById: Map<string, ReviewNode>
  edgeById: Map<string, Review['edges'][number]>
  stepById: Map<string, Review['story'][number]>
}

function indexReviewForPlacement(review: Review): PlacementIndex {
  const filePathById = new Map<string, string>()
  for (const file of review.files) if (!filePathById.has(file.id)) filePathById.set(file.id, file.path)
  const nodeById = new Map<string, ReviewNode>()
  for (const node of review.nodes) if (!nodeById.has(node.id)) nodeById.set(node.id, node)
  const edgeById = new Map<string, Review['edges'][number]>()
  for (const edge of review.edges) if (!edgeById.has(edge.id)) edgeById.set(edge.id, edge)
  const stepById = new Map<string, Review['story'][number]>()
  for (const step of review.story) if (!stepById.has(step.id)) stepById.set(step.id, step)
  return { filePathById, nodeById, edgeById, stepById }
}

interface PreparedAnchor {
  path: string
  shown: ShownLines
  side: HostSide
  startLine: number
  endLine: number
}

function prepareAnchors(node: ReviewNode, filePathById: ReadonlyMap<string, string>, commentable: Commentable): PreparedAnchor[] {
  const right: PreparedAnchor[] = []
  const left: PreparedAnchor[] = []
  for (const anchor of node.anchors) {
    const path = filePathById.get(anchor.fileId)
    const shown = path ? commentable.get(path) : undefined
    if (!path || !shown) continue
    if (anchor.side === 'added') right.push({ path, shown, side: 'RIGHT', startLine: anchor.startLine, endLine: anchor.endLine })
    else left.push({ path, shown, side: 'LEFT', startLine: anchor.startLine, endLine: anchor.endLine })
  }
  return right.length === 0 ? left : left.length === 0 ? right : [...right, ...left]
}

/** Where a part goes at one closeness, at head first: its first such line the host shows. Null when it has none. */
function partPlacePrepared(ordered: readonly PreparedAnchor[], closeness: Closeness): HostPlace | null {
  for (const anchor of ordered) {
    const lines = closeness === 'shown' ? anchor.shown[anchor.side] : anchor.side === 'RIGHT' ? anchor.shown.added : anchor.shown.removed
    for (let line = anchor.startLine; line <= anchor.endLine; line += 1) if (lines.has(line)) return { path: anchor.path, side: anchor.side, line }
  }
  return null
}

/** Where comments about several parts go: the first part with a changed line the host shows, else the first with any line shown. */
function partsPlace(ids: readonly (string | undefined)[], index: PlacementIndex, commentable: Commentable): HostPlace | null {
  const prepared: PreparedAnchor[][] = []
  for (const id of ids) {
    if (id === undefined) continue
    const node = index.nodeById.get(id)
    if (node) prepared.push(prepareAnchors(node, index.filePathById, commentable))
  }
  for (const closeness of CLOSENESS) {
    for (const anchors of prepared) {
      const place = partPlacePrepared(anchors, closeness)
      if (place) return place
    }
  }
  return null
}

/** The rule's place for a note: its own lines kept when the host shows them, else what it is about, else nothing. */
function ruleOf(index: PlacementIndex, note: Note, commentable: Commentable, detached: boolean): PlacedComment | null {
  const parts = (...ids: (string | undefined)[]) => partsPlace(ids, index, commentable)
  const moved = (place: HostPlace | null): PlacedComment | null => (place ? { place, by: 'rule' } : null)
  const { target } = note
  if (target.kind === 'lines') {
    const path = index.filePathById.get(target.fileId) ?? target.fileId
    const side: HostSide = target.side === 'added' ? 'RIGHT' : 'LEFT'
    const own: HostPlace = { path, side, line: target.endLine, ...(target.startLine < target.endLine ? { start_line: target.startLine } : {}) }
    // Lines that no longer hold what the comment was written on are never guessed at: only the agent places it then.
    if (detached) return null
    if (takes(commentable, own)) return { place: own }
    for (let line = target.endLine; line >= target.startLine; line -= 1) if (takes(commentable, { path, side, line })) return moved({ path, side, line })
    return null
  }
  if (target.kind === 'node') return moved(parts(target.node))
  if (target.kind === 'wire') {
    const edge = index.edgeById.get(target.wire)
    // The line that reaches the other part is in the caller: the part a wire of who calls is drawn to.
    return moved(edge?.kind === 'called-by' ? parts(edge.to, edge.from) : parts(edge?.from, edge?.to))
  }
  return moved(parts(...(index.stepById.get(note.step)?.focus ?? [])))
}

/**
 * Where each comment goes on the code host, by note id: the agent's place when the host shows it, else the rule's. A
 * comment with no place the host shows is left out, and goes in the review's words.
 */
export function placeComments({ review, notes, commentable, detached = new Set(), agent = new Map(), rules }: {
  review: Review
  notes: readonly Note[]
  commentable: Commentable
  detached?: ReadonlySet<string>
  /** Where the placing agent put comments, with their words. A place the host does not show is not taken. */
  agent?: ReadonlyMap<string, { place: HostPlace; body: string }>
  /** Optional precomputed rule placements to avoid recomputing `ruleOf` after `toPlace`. */
  rules?: ReadonlyMap<string, PlacedComment | null>
}): Map<string, PlacedComment> {
  const index = rules ? null : indexReviewForPlacement(review)
  const placed = new Map<string, PlacedComment>()
  for (const note of notes) {
    const rule = rules && rules.has(note.id) ? rules.get(note.id)! : ruleOf(index ?? indexReviewForPlacement(review), note, commentable, detached.has(note.id))
    const kept = rule && rule.by == null
    const fromAgent = agent.get(note.id)
    if (!kept && fromAgent && takes(commentable, fromAgent.place)) placed.set(note.id, { place: fromAgent.place, body: fromAgent.body, by: 'agent' })
    else if (rule) placed.set(note.id, rule)
  }
  return placed
}

/** Precomputes rule-based placements and the notes needing agent placement in a single pass. */
export function planPlacement(review: Review, notes: readonly Note[], commentable: Commentable, detached: ReadonlySet<string> = new Set()): {
  rules: Map<string, PlacedComment | null>
  pending: Note[]
} {
  const index = indexReviewForPlacement(review)
  const rules = new Map<string, PlacedComment | null>()
  const pending: Note[] = []
  for (const note of notes) {
    const rule = ruleOf(index, note, commentable, detached.has(note.id))
    rules.set(note.id, rule)
    if (rule == null || rule.by === 'rule') pending.push(note)
  }
  return { rules, pending }
}

/** The comments the rule could not keep on their own lines: what the placing agent is asked to place. */
export function toPlace(review: Review, notes: readonly Note[], commentable: Commentable, detached: ReadonlySet<string> = new Set()): Note[] {
  return planPlacement(review, notes, commentable, detached).pending
}

/**
 * The lines of a review's parts, by file and side: where a comment may go on a change with no code host to take it,
 * such as hobkin's own change, whose comments go to its agent. A part's lines count as changed, since nothing narrower
 * is known here.
 */
export function partLines(review: Review): Commentable {
  const filePathById = new Map<string, string>()
  for (const file of review.files) if (!filePathById.has(file.id)) filePathById.set(file.id, file.path)
  const shown = new Map<string, ShownLines>()
  for (const node of review.nodes) {
    for (const anchor of node.anchors) {
      const path = filePathById.get(anchor.fileId) ?? anchor.fileId
      let lines = shown.get(path)
      if (!lines) {
        lines = { RIGHT: new Set<number>(), LEFT: new Set<number>(), added: new Set<number>(), removed: new Set<number>() }
        shown.set(path, lines)
      }
      const [side, changed] = anchor.side === 'added' ? [lines.RIGHT, lines.added] : [lines.LEFT, lines.removed]
      for (let line = anchor.startLine; line <= anchor.endLine; line += 1) {
        side.add(line)
        changed.add(line)
      }
    }
  }
  return shown
}
