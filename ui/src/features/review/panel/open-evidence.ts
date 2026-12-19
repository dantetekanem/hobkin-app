import type { ReviewObservation } from '#shared/review/types.ts'
import type { SessionStore } from '../state/session.ts'

/** Open cited source or a test case without switching to another step. Closing the code returns to the same Brief or topic. */
export function openEvidenceNode(store: Pick<SessionStore, 'getState'>, id: string, target: 'node' | 'source' | ReviewObservation = 'node'): void {
  const session = store.getState()
  const node = session.nodeOf.get(id)
  if (!node || session.editor) return
  if (target === 'node' && node.kind !== 'test') return session.reach(id)

  const anchored = node.anchors.some(anchor => anchor.startLine > 0 && anchor.endLine >= anchor.startLine &&
    session.review.files.some(file => file.id === anchor.fileId && !file.binary))
  if (!anchored) return session.say('This review has no source lines here.')

  if (session.proof) session.closeProof()
  // A second request for the same case should re-aim the diff, not keep a previous scroll or note selection.
  if (session.code === id) session.closeCode()
  session.showSource(id, typeof target === 'object' ? target : undefined)
}
