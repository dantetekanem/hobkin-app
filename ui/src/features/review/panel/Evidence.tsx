import { useMemo, useRef, useState } from 'react'
import { conflictKey, conflictRequest, type ConflictRequest } from '#shared/review/conflict.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import { useReviewAgent, type DiscussCommand } from '../agent/agent-store.ts'
import { differentRange } from './investigate.ts'
import type { Tone } from '../../proofs/run/run-view.ts'
import { useReduced, useSession, useSessionStore } from '../state/context.tsx'
import { useReviewSlide } from '../useReviewSlide.ts'
import { checkLines, type EvidenceFacts } from './evidence.ts'
import { InlineCode } from './InlineCode.tsx'
import { openEvidenceNode } from './open-evidence.ts'

const WORDS: Readonly<Record<Tone, string>> = { ok: 'text-foreground', bad: 'text-bad-fg', warn: 'text-warn-fg', live: 'text-foreground', quiet: 'text-muted-foreground' }

function RecoverConflict({ id, request, command, editing }: {
  id: string; request: ConflictRequest; command: DiscussCommand; editing: boolean
}) {
  const agent = useReviewAgent(state => state.of(id))
  const [confirm, setConfirm] = useState(false)
  const confirmation = useRef<HTMLDivElement>(null)
  const reduced = useReduced()
  useReviewSlide(confirmation, confirm ? 'confirm' : null, 0, reduced)
  const [receipt, setReceipt] = useState<{ agent: string; sent: boolean } | null>(null)
  const number = request.pull?.split('/').at(-1)
  const send = async () => {
    const agents = useReviewAgent.getState()
    if (editing || agents.of(id).busy) return
    const result = await agents.discuss(id, command, request)
    setConfirm(false)
    if (result) setReceipt({ agent: result.hobkin, sent: result.sent })
  }
  if (receipt && agent.hobkin === receipt.agent && agent.open) return <p role="status" className="mt-1 text-xs">{receipt.sent ? 'Sent to the review agent.' : 'Already sent. See the review agent’s update.'}</p>
  const button = 'rv-matter mt-1 rounded-md border border-border px-2 py-1 font-heading font-semibold disabled:opacity-60'
  return (
    <div className="my-1" onKeyDown={event => {
      if (confirm && event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); setConfirm(false) }
    }}>
      <button type="button" data-stop className={button} disabled={editing || agent.busy} aria-expanded={number ? confirm : undefined}
        onClick={() => number ? setConfirm(!confirm) : void send()}>
        {agent.busy ? 'Sending…' : confirm ? 'Cancel' : 'Refresh, rebase & re-review'}
      </button>
      {number ? <div ref={confirmation} hidden={!confirm}>
        <p className="mt-1 text-xs text-muted-foreground">The agent will rebase locally onto {request.base}, resolve conflicts and test. It will push the result as an update commit, then request a new review. No history rewrite or PR merge.</p>
        <button type="button" data-stop className={button} disabled={!confirm || editing || agent.busy} onClick={send}>
          Push update to PR #{number} &amp; re-review
        </button>
      </div> : <p className="mt-1 text-xs text-muted-foreground">The agent will resolve conflicts and test locally. Nothing is pushed or merged.</p>}
      {agent.error ? <p role="status" className="mt-1 text-xs text-bad-fg">{agent.error}</p> : null}
    </div>
  )
}

/** The totals describe the whole run; the action names the specific case that will open. */
export function Evidence({ merge, ci, target, listedNode, status, command }: Pick<EvidenceFacts, 'merge' | 'ci' | 'target'> & {
  listedNode?: string; status?: ReviewStatus | null; command?: DiscussCommand | null
}) {
  const store = useSessionStore()
  const review = useSession((session) => session.review)
  const editing = useSession((session) => session.editor != null)
  const request = command && status && !differentRange(review, status) ? conflictRequest(status, review.change.base) : null
  const lines = useMemo(() => checkLines({ nodes: review.nodes, merge, ci, candidate: review.change.head, target }), [merge, ci, review, target])

  return (
    <ul aria-label="Checks" className="flex flex-col gap-1 text-[13.5px] leading-snug [overflow-wrap:anywhere]">
      {lines.map(({ key, text, tone, label, opens }) => {
        const test = opens?.to === 'node' && opens.id !== listedNode ? review.nodes.find(node => node.id === opens.id) : null
        return (
          <li key={key}>
            <span className="mr-2 text-muted-foreground">{label}</span>
            <span className={WORDS[tone]}>{text}</span>
            {key === 'merge' && request && command ? (
              <RecoverConflict key={conflictKey(request)} id={review.id} request={request} command={command} editing={editing} />
            ) : null}
            {test ? (
              <button type="button" data-stop disabled={editing} onClick={() => openEvidenceNode(store, test.id)}
                className="rv-matter -mx-2 block rounded-md px-2 py-1 text-left disabled:text-muted-foreground">
                <span className="font-heading font-semibold">Open test: </span><InlineCode text={test.title} />
              </button>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
