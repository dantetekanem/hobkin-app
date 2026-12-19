import type { Ref } from 'react'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { Review } from '#shared/review/types.ts'
import { openTarget } from '@/features/home/navigate.ts'
import { assessmentOf } from '@/features/work/review-follow.ts'
import type { Note } from '../notes/notes.ts'
import { useReviewMemory, useSession, useSessionStore } from '../state/context.tsx'
import type { AskReview } from './ask.ts'
import { traceStep } from './brief.ts'
import { InlineCode } from './InlineCode.tsx'
import { differentRange, type PrimaryDecision } from './investigate.ts'
import { openEvidenceNode } from './open-evidence.ts'
import { headerBadge, type UnitMatter } from './sidebar.ts'
import { DecisionActions } from './WhatMatters.tsx'

/** Actions on the review itself, independent of permission to publish a verdict. */
export function ReviewFollowUp({ ref, review, status, notes, decision, risks, local, live, ask, close }: {
  ref?: Ref<HTMLDivElement> | undefined
  review: Review
  status?: ReviewStatus | null
  notes: readonly Note[]
  decision?: PrimaryDecision | null
  risks?: readonly UnitMatter[]
  local: boolean
  live: boolean
  ask?: AskReview | null
  close: () => void
}) {
  const store = useSessionStore()
  const editing = useSession(session => session.editor != null)
  const draft = useReviewMemory(memory => memory.of(review).draft)
  const historical = differentRange(review, status ?? null)
  const badge = live && status && !historical ? headerBadge(null, assessmentOf(status)) : null
  const item = badge?.kind === 'rated' ? badge.fix?.opens : null
  const pending = notes.filter(note => note.author === 'user' && note.sent == null)
  const other = historical ? [] : risks?.filter(unit => unit.level === 'high' && decision?.scope.key !== `unit:${unit.key}`) ?? []
  const investigate: AskReview | null = live && ask ? (...args) => { close(); return ask(...args) } : null
  const follow = (risk: UnitMatter) => {
    close()
    if (risk.step != null) traceStep(store, risk.step)
    else if (risk.node) openEvidenceNode(store, risk.node)
  }
  return (
    <div ref={ref} data-review-follow-up className="flex flex-col gap-3 px-2.5 py-2 text-sm leading-relaxed [overflow-wrap:anywhere] [&_.rv-matter]:border [&_.rv-matter]:border-border [&_.rv-matter]:bg-background">
      {item ? (
        <button type="button" className="self-start font-semibold underline underline-offset-4" onClick={() => {
          close()
          openTarget(item.action ? { to: 'action', id: item.action } : { to: 'screen', screen: 'actions' })
        }}>{item.action ? 'Open this Action Item' : 'Open Action Items'} →</button>
      ) : null}
      {decision ? (
        <section className="grid gap-1.5" aria-label="Review finding">
          <h3 className={`font-heading text-base font-semibold ${decision.verdict === 'hold' ? 'text-warn-fg' : ''}`}><InlineCode text={decision.headline} /></h3>
          <p><InlineCode text={decision.observed} /></p>
          {decision.nextCheck ? <p><strong>{decision.primaryAction?.actionId === 'test-error' ? 'Still unverified: ' : 'Next check: '}</strong><InlineCode text={decision.nextCheck} /></p> : null}
          {!historical ? <DecisionActions decision={decision} ask={investigate} onFollow={close} /> : null}
        </section>
      ) : null}
      {other.length ? (
        <section className="grid gap-1 border-t border-border pt-2" aria-label="Additional risks">
          <h3 className="font-heading font-semibold">Also check</h3>
          {other.map(risk => risk.step != null || risk.node ? (
            <button type="button" className="w-fit text-left underline underline-offset-4 hover:text-sun-fg" key={risk.key} onClick={() => follow(risk)}><InlineCode text={risk.text} /> →</button>
          ) : <p key={risk.key}><InlineCode text={risk.text} /></p>)}
        </section>
      ) : null}
      {pending.length ? (
        <section className="grid gap-2 border-t border-border pt-2" aria-label="Unsent notes">
          <h3 className="font-heading font-semibold">Your unsent notes · {pending.length}</h3>
          {pending.map(note => (
            <div key={note.id} className="rounded-xl bg-background px-3 py-2">
              <p className="whitespace-pre-wrap"><InlineCode text={note.text} /></p>
              {!draft && !editing ? <button type="button" className="mt-1 text-sm font-semibold underline underline-offset-2" onClick={() => {
                store.getState().editNote(note.id)
                if (store.getState().editor?.editing === note.id) close()
              }}>Edit {note.intent}</button> : null}
            </div>
          ))}
        </section>
      ) : null}
      {local && !editing && !draft ? (
        <button type="button" className="self-start rounded-full border border-border bg-background px-3 py-1.5 font-heading font-semibold hover:bg-secondary" onClick={() => {
          close()
          store.getState().startNote('comment')
        }}>Add a comment</button>
      ) : null}
      {local ? <p className="text-[13px] text-muted-foreground">{live ? 'Submission unavailable.' : 'Local preview. Notes stay here. Nothing can be sent or merged.'}</p> : null}
    </div>
  )
}
