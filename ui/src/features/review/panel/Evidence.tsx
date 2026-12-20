import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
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

export function RecoveryAction({ id, request, command, editing }: {
  id: string; request: ConflictRequest; command: DiscussCommand; editing: boolean
}) {
  const agent = useReviewAgent(state => state.of(id))
  const [confirm, setConfirm] = useState(false)
  const confirmation = useRef<HTMLDivElement>(null)
  const reduced = useReduced()
  useReviewSlide(confirmation, confirm ? 'confirm' : null, 0, reduced)
  const [receipt, setReceipt] = useState<{ agent: string; sent: boolean } | null>(null)
  const number = request.pull?.split('/').at(-1)
  const push = request.forcePush
  const needsConfirmation = !!push || !!number
  const confirmingPush = !!push && confirm
  useLayoutEffect(() => {
    if (confirmingPush) confirmation.current?.querySelector('button')?.focus()
  }, [confirmingPush])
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
    <div className="my-1 shrink-0 text-[13.5px]" onKeyDown={event => {
      if (push && event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
      if (confirm && event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); setConfirm(false) }
    }}>
      <button type="button" data-stop className={button} disabled={editing || agent.busy} aria-expanded={needsConfirmation ? confirm : undefined}
        data-show-push={push && !confirm ? '' : undefined} aria-keyshortcuts={push && !confirm ? 'F' : undefined}
        onClick={() => needsConfirmation ? setConfirm(!confirm) : void send()}>
        {agent.busy ? 'Sending…' : confirm ? 'Cancel' : push ? (
          <><Kbd className="mr-1.5">F</Kbd>Ask agent to force push this and fix any necessary issue</>
        ) : 'Refresh, rebase & re-review'}
      </button>
      {needsConfirmation ? <div ref={confirmation} hidden={!confirm}>
        {push ? (
          <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">The agent will fix blockers and run checks. This can rewrite the history of <strong>{push.branch}</strong> if the remote hasn’t moved. It won’t merge or discard local edits.</p>
        ) : <p className="mt-1 text-xs text-muted-foreground">The agent will rebase locally onto {request.base}, resolve conflicts and test. It will push the result as an update commit, then request a new review. No history rewrite or PR merge.</p>}
        <button type="button" data-stop className={button} disabled={!confirm || editing || agent.busy} onClick={send}>
          {push ? 'Confirm force push' : `Push update to PR #${number} & re-review`}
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
              <RecoveryAction key={conflictKey(request)} id={review.id} request={request} command={command} editing={editing} />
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
