import { unavailableCi } from '#shared/review/ci.ts'
import { ChevronsRight } from 'lucide-react'
import { animate, motion, useTransform } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeAssessment } from '#shared/review/assessment.ts'
import { IDLE_STATUS, type ReviewStatus } from '#shared/review/status.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { useDragEdge } from '@/app/drag-edge.ts'
import { spring } from '@/lib/motion.ts'
import { assessmentOf } from '@/features/work/review-follow.ts'
import { useReduced, useRig, useSession, useSessionStore } from '../state/context.tsx'
import { useReviewSlide } from '../useReviewSlide.ts'
import type { Size } from '../story/camera.ts'
import type { VerdictCommands, VerdictOutcome } from '../verdict.ts'
import { Actions } from './Actions.tsx'
import { Evidence } from './Evidence.tsx'
import { DecisionPage } from './DecisionPage.tsx'
import { graphReading } from './defense.ts'
import { primaryDecision } from './investigate.ts'
import { proofRoom } from '../proof/beside.ts'
import { draftWorkRequest, type AskCommand } from './ask.ts'
import { MENU, PanelHeader } from './Header.tsx'
import { pullMergeOf } from './merge.ts'
import { NoteRow } from './notes.tsx'
import { panelSections } from './sections.ts'
import { SuggestedComments } from './SuggestedComments.tsx'
import { whatMatters } from './sidebar.ts'
import { useAskHobkin } from './use-ask.ts'
import { WhatMatters } from './WhatMatters.tsx'
import { useModelRows } from '../story/use-model-checks.ts'
import { bindEvidencePanel, readEvidencePart } from './evidence-drive.ts'

export { NoteMarks } from './notes.tsx'

/** How much of the panel stays in view while it is hidden. */
export const STEPS_STRIP = 52

/** The panel's width, for a canvas of a given width. It never takes more than what leaves the graph room to breathe. */
export function stepsPanelWidth(canvas: number): number {
  return Math.round(Math.max(248, Math.min(372, canvas * 0.3, canvas - 300)))
}

/** What the review screen hands the panel: whether it is live, how the preparation stands, the way out, and the verdict. */
export interface PanelChrome {
  live: boolean
  /** While the graph is preparing, its note input and evidence destinations are not mounted. */
  preparing?: boolean
  preparation: ReviewStatus | null
  /** The change review, once it is ready. */
  assessment: ChangeAssessment | null
  rebuild: () => void
  close: () => void
  /** The host's own verdict commands, for a live review. */
  verdict?: VerdictCommands | null
  /** Keeps the reviewer's notes in the host, so a verdict the host shows is done with them as they are. */
  saveNotes?: () => Promise<void>
  /** Sends to hobkin, for a live review. */
  ask: AskCommand | null
  /** Hears of a verdict the host did. The verdict is under way until what it does next has started. */
  landed?: (verdict: VerdictOutcome, message: string) => void | Promise<void>
  /** The review's agent is open beside the review (spec 086): the panel tucks to its strip until it closes (`tuckPanel`). */
  tucked?: boolean
}

/**
 * Whether the panel is hidden, and why: the reviewer hid it (`hidden`), or the review's agent is open (`tucked`) and the
 * reviewer has not brought it back meanwhile (`out`).
 */
export interface PanelHide {
  hidden: boolean
  tucked: boolean
  out: boolean
}

/** The panel shows only its strip: while it is tucked, unless the reviewer brought it back; otherwise as they chose. */
export const panelShut = ({ hidden, tucked, out }: PanelHide): boolean => (tucked ? !out : hidden)

/** \ or a chevron: the reviewer hides the panel or brings it back. While it is tucked, that holds for the tuck alone. */
export function showPanel(state: PanelHide, show: boolean): PanelHide {
  return state.tucked ? { ...state, out: show } : { ...state, hidden: !show }
}

/** The review's agent opens, or closes: the panel tucks, or is again as the reviewer had it, and a choice made during the tuck goes. */
export function tuckPanel(state: PanelHide, tucked: boolean): PanelHide {
  return state.tucked === tucked ? state : { ...state, tucked, out: false }
}

const HEADING = 'font-heading text-[12.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase'

/**
 * The review panel, on the left of the review, full height, in the order the user reads a review (2026-11-12: "the
 * order is: this step > description that matters for me > agent I can ping and ask > other info"), where the step is
 * told on the canvas, in its card, and never again here ("step is just duplicating side bar"). At its top, the same
 * for the whole review: which project changes, the title with its overall risk, its size and its commits. Then, in the
 * middle, the decision (unless the opening already shows it), specific checks and the reviewer's notes; in Free Roam,
 * where no story says it, also what the change does. The middle scrolls only when it does not fit. At its
 * foot, never scrolling and in the same places for every review, the verdict: Submit and Discuss (`Actions`). A note is
 * written, and the review's agent asked, in the review's input at the bottom of the canvas (`NoteInput`), and the agent
 * answers beside the review, in its own conversation: nothing here imitates the chat (the user, 2026-11-12).
 *
 * The reviewer can hide it with its chevron or \. Only opening the review agent tucks it to the same strip.
 * A press of \ brings it back for the rest of that tuck, then it is as the reviewer had it. Hidden, it comes back
 * while the keyboard is in it. The camera leaves space for the visible part of the panel.
 *
 * Purpose of the motion: spatial consistency. It slides on the same spring as the canvas grows on, so hiding it and
 * bringing it straight back turns it round from where it is. Nothing in it is dimmed or blurred on the way.
 */
export function StepsPanel({ canvas, chrome, brief = false }: { canvas: Size; chrome: PanelChrome; brief?: boolean }) {
  const store = useSessionStore()
  const rig = useRig()
  const reduced = useReduced()
  const panel = useRef<HTMLElement>(null)
  const noteList = useRef<HTMLDivElement>(null)
  const noteRows = useRef<HTMLOListElement>(null)
  const review = useSession((session) => session.review)
  const steps = useSession((session) => session.view.story)
  const nodes = useSession((session) => session.view.nodes)
  const notes = useSession((session) => session.notes)
  const removed = useSession((session) => session.view.removed)
  const mode = useSession((session) => session.mode)
  const tucked = chrome.tucked === true
  const [hiding, setHiding] = useState<PanelHide>(() => ({ hidden: false, tucked, out: false }))
  const [within, setWithin] = useState(false)
  if (hiding.tucked !== tucked) setHiding(tuckPanel(hiding, tucked))
  const shut = panelShut(hiding)

  const width = stepsPanelWidth(canvas.width)
  const open = !shut || within
  const left = open ? width : STEPS_STRIP
  const proof = useSession((session) => session.proof != null) ? proofRoom(canvas.width - left) : null
  useEffect(() => store.getState().setPanelOpen(open), [open, store])
  // The window's drag strip starts where the part of the panel on screen ends, so its top line takes its own clicks.
  useEffect(() => {
    useDragEdge.getState().set(open ? width : STEPS_STRIP)
    return () => useDragEdge.getState().set(0)
  }, [open, width])

  // How much of the panel is on screen. The camera reads this as covered, and the panel reads its own place from it.
  useEffect(() => {
    const visible = open ? width : STEPS_STRIP
    if (reduced) {
      rig.side.jump(visible)
      return
    }
    const playing = animate(rig.side, visible, spring.screen)
    return () => playing.stop()
  }, [open, reduced, rig, width])
  const place = useTransform(() => `translateX(${Math.min(0, rig.side.get() - width)}px)`)
  // The strip covers what the panel holds as it goes, and leaves as it comes back.
  const strip = useTransform(() => 1 - Math.max(0, Math.min(1, (rig.side.get() - STEPS_STRIP) / Math.max(1, width - STEPS_STRIP))))

  const matters = useMemo(() => whatMatters(review, chrome.assessment, steps, nodes), [chrome.assessment, nodes, review, steps])
  // A pull request's merge and CI, as its code host last said them, show in the evidence before any press.
  const merge = useMemo(() => {
    const status = chrome.preparation
    const pull = pullMergeOf(status)
    if (pull || !status?.code?.conflict || status.head !== review.change.head || status.stale) return pull
    return { state: 'conflicts' as const, base: status.code.base, head: status.head, ci: null }
  }, [chrome.preparation, review.change.head])
  const models = useModelRows()
  // A local preview has the saved assessment but no host status. Use its actual range and observation.
  const comparison = useMemo<ReviewStatus | null>(() => {
    if (chrome.preparation || !chrome.assessment) return chrome.preparation
    const { head, summary } = chrome.assessment
    return { ...IDLE_STATUS(review.id), head, assessment: { state: 'ready', head, summary } }
  }, [chrome.preparation, chrome.assessment, review.id])
  const decision = useMemo(() => primaryDecision(review, matters, comparison, steps, models), [review, matters, comparison, steps, models])
  const hasWalk = useSession(session => session.walk.steps.some(step => step.kind === 'walk'))
  const graph = useMemo(() => graphReading(review, steps, comparison, chrome.assessment, hasWalk),
    [review, steps, comparison, chrome.assessment, hasWalk])
  const action = decision?.evidenceTarget
  const actionNode = action && 'node' in action ? action.node : undefined
  // A mapped example breaks ties in the checks, but isn't a second decision action.
  const target = useMemo(() => {
    const example = graph?.example?.test
    if (!example || (actionNode && graph.plan.nodes.get(actionNode)?.kind === 'test')) return action
    return { node: example.node.id }
  }, [graph, action, actionNode])
  const seen = useSession((session) => session.seen)
  const status = chrome.preparation ? assessmentOf(chrome.preparation) : undefined
  const ci = chrome.preparation?.ci ?? (chrome.live ? unavailableCi(review.change.head) : null)
  useLayoutEffect(() => bindEvidencePanel(store, {
    open,
    toggle: (show) => {
      setHiding((before) => showPanel(before, show))
      if (!show) panel.current?.closest<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
    },
    read: (part) => readEvidencePart(part, { session: store, open, review, matters, preparation: chrome.preparation, assessment: chrome.assessment, status, models, seen, merge, ci, target, panel: panel.current }),
  }), [store, open, steps, review, matters, chrome.assessment, chrome.preparation, status, merge, ci, models, seen, target])
  // A quick link's words go to the review's agent at once, which answers beside the review.
  const ask = useAskHobkin(chrome.live && !chrome.preparing ? chrome.ask : null)
  const draftWork = draftWorkRequest(review, notes, chrome.preparation)
  const [draftSend, setDraftSend] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')

  // The notes in the order they were written, the newest last.
  const listed = useMemo(() => [...notes].sort((a, b) => a.at - b.at), [notes])
  const shows = panelSections({ mode, does: null, notices: review.notices.length, notes: notes.length })
  const looks = (shows.notices ? review.notices.length : 0) + (removed.length > 0 ? 1 : 0)
  // The frame's menu floats over the top middle of the canvas. Where it covers the panel's top, the header flows around
  // it. On a canvas so narrow that too little would be left beside it, the header starts under it.
  const overlap = Math.max(0, Math.round(width - (canvas.width - MENU.width) / 2 + MENU.gap))
  const under = overlap > width - 150

  const hide = () => {
    setHiding((before) => showPanel(before, false))
    // The keyboard, which held it open, goes back to the graph.
    panel.current?.closest<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
  }
  const bringBack = () => setHiding((before) => showPanel(before, true))
  const toggle = useRef(hide)
  toggle.current = shut ? bringBack : hide

  // Reveal the newest note, starting at its author if it is taller than the list.
  useLayoutEffect(() => {
    const element = noteList.current
    if (!element) return
    const newest = element.querySelector('ol > :last-child')
    element.scrollTop = element.scrollHeight - Math.max(element.clientHeight, newest?.clientHeight ?? 0)
  }, [listed.length])
  useReviewSlide(noteRows, listed.length, 0, reduced || !open)
  // \ (`rv-toggle`) hides the panel, or brings it back.
  useEffect(() => {
    const element = panel.current
    if (!element) return
    const flip = () => toggle.current()
    element.addEventListener('rv-toggle', flip)
    return () => element.removeEventListener('rv-toggle', flip)
  }, [])

  return <>
    {brief && !chrome.preparing && !proof?.covers ? (
      <DecisionPage matters={matters} assessment={chrome.assessment} graph={graph} status={comparison} decision={decision} ask={ask}
        left={left} right={proof?.width} room={Math.max(0, canvas.width - left - (proof?.width ?? 0))} />
    ) : null}
    <motion.aside
      ref={panel}
      aria-label="Review"
      data-rv-steps
      data-open={open}
      className="rv-steps absolute top-0 bottom-0 left-0 z-[15] flex flex-col"
      style={{ width, transform: place }}
      onFocus={() => setWithin(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setWithin(false)
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col" style={{ paddingTop: under ? MENU.bottom - 14 : 0 }}>
        <PanelHeader
          review={review}
          overlap={under ? 0 : overlap}
          onHide={hide}
          onClose={chrome.close}
          live={chrome.live}
          preparation={chrome.preparation}
          assessment={chrome.assessment}
          rebuild={chrome.rebuild}
          hasDecision={decision != null && !chrome.preparing}
        />

        <div className="rv-scroll min-h-0 flex-1 overflow-y-auto">
          {!chrome.preparing ? (
            <WhatMatters matters={matters} ask={ask} status={comparison} decision={decision} models={models} brief={brief}
              checks={<Evidence target={target} merge={merge} ci={ci} listedNode={brief ? undefined : actionNode}
                status={chrome.preparation} command={chrome.live ? chrome.ask : null} />} />
          ) : null}

          {!chrome.preparing ? <SuggestedComments className="mx-4 mb-3" /> : null}

          {shows.comments ? (
            <section aria-label="Comments and questions" className="flex flex-col gap-2 px-4 pt-3 pb-3">
              <h3 className={HEADING}>Comments and questions</h3>
              {draftWork && ask && chrome.live && !chrome.preparation?.landing ? (
                <div className="flex flex-col gap-1">
                  <button
                    type="button"
                    data-stop
                    disabled={draftSend === 'sending'}
                    className="self-start rounded-full bg-secondary px-3 py-1.5 font-heading text-[13px] font-semibold"
                    onClick={async () => {
                      setDraftSend('sending')
                      try {
                        setDraftSend((await ask(draftWork)) ? 'sent' : 'failed')
                      } catch {
                        setDraftSend('failed')
                      }
                    }}
                  >
                    {draftSend === 'sending' ? 'Sending…' : 'Work through draft comments'}
                  </button>
                  <p className="text-[12.5px] text-muted-foreground">{draftSend === 'failed' ? 'Not sent. Try again.' : draftSend === 'sent' ? 'Sent to the review’s agent. Your drafts are kept.' : 'Ask the review’s agent to work on your PR locally. Nothing is pushed or posted.'}</p>
                </div>
              ) : null}
              <div ref={noteList} className="rv-scroll max-h-[240px] overflow-y-auto" aria-label="Notes">
                <ol ref={noteRows} className="flex flex-col gap-1.5">
                  {listed.map((note) => (
                    <NoteRow key={note.id} note={note} review={review} />
                  ))}
                </ol>
              </div>
            </section>
          ) : null}

          {looks > 0 ? (
            <footer className="px-4 py-2 text-[12.5px] text-muted-foreground">
              <details>
                <summary className="cursor-default text-[13px]">{looks} notes on this review</summary>
                <div className="mt-1 flex flex-col gap-1 text-[13px] leading-snug">
                  {shows.notices ? review.notices.map((notice) => <p key={notice}>{notice}</p>) : null}
                  {removed.length > 0 ? (
                    <p>
                      {removed.length === 1 ? 'One proposed wire is removed.' : `${removed.length} proposed wires are removed.`}{' '}
                      <button type="button" className="font-medium underline underline-offset-2" onClick={() => removed.forEach((edge) => store.getState().decideWire(edge.id, null))}>
                        Bring {removed.length === 1 ? 'it' : 'them'} back
                      </button>
                    </p>
                  ) : null}
                </div>
              </details>
            </footer>
          ) : null}
        </div>

        {/* The verdict never scrolls: its foot is the same place for every review. */}
        {!chrome.preparing || chrome.verdict || ask || chrome.preparation?.landing?.state === 'merged' ? (
          <div className="shrink-0 border-t border-border px-4 pt-3 pb-3.5">
            <Actions review={review} decision={chrome.preparing ? null : decision} risks={chrome.preparing ? undefined : matters.units} notes={notes} live={chrome.live} verdict={chrome.verdict} saveNotes={chrome.saveNotes} status={chrome.preparation} rebuild={chrome.rebuild} ask={ask ? chrome.ask : null} {...(chrome.landed ? { landed: chrome.landed } : {})} />
          </div>
        ) : null}
      </div>

      {/* Hidden, the strip says the panel is there and brings it back. */}
      <motion.div
        aria-hidden={open}
        inert={open}
        className="rv-strip absolute inset-y-0 right-0 flex flex-col items-center gap-3 pt-3"
        style={{ width: STEPS_STRIP, opacity: strip, pointerEvents: open ? 'none' : 'auto' }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-stop
                aria-label="Show the panel"
                onClick={bringBack}
                className="grid size-9 place-items-center rounded-full text-muted-foreground transition-[background-color,color,transform] duration-[160ms] ease-[var(--ease-out)] hover:bg-secondary hover:text-foreground active:scale-[0.94] [&_svg]:size-4"
              />
            }
          >
            <ChevronsRight />
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6}>
            Show the panel <Kbd>{'\\'}</Kbd>
          </TooltipContent>
        </Tooltip>
        <span className="font-heading text-[12.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase [writing-mode:vertical-rl]">Review</span>
      </motion.div>
    </motion.aside>
  </>
}
