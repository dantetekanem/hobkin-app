import { keyLabel } from '@/lib/platform.ts'
import { Compass, Moon, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { hostStore, isLive } from '@/lib/host/index.ts'
import { useView } from '@/app/view-store.ts'
import { useStill } from '@/app/still.ts'
import { useChat } from '../chat/chat-store.ts'
import { useReportReply } from '../reports/reply.ts'
import { useOpportunities } from './use-opportunities.ts'
import { isLesson, lessons, type Lesson } from './lessons.ts'
import { openSession, saveSession } from './session.ts'
import type { Opportunity } from './observe.ts'
import './tip.css'

const READ_MS = 30_000
const DIALOG = '[aria-modal="true"], dialog[open], [role="menu"]'
const occupied = () => typeof document !== 'undefined' && (document.hidden || Boolean(document.querySelector(DIALOG)))

export function DiscoveryCard(props: { home: string | null; quiet: boolean }) {
  return <HomeTips key={props.home} {...props} />
}

const featureLessons: Record<string, readonly Lesson[]> = {
  home: ['widgets', 'refresh-widget'], reports: ['report-reply', 'catch-up'], actions: ['discuss', 'own-answer'],
  reviews: ['review-pass'], work: ['non-code'], project: ['plan'], memory: ['memory', 'expiry'], settings: ['tiers', 'directions'],
  canvas: ['redraw', 'canvas-preview'], integrations: ['integrations'], agent: ['compare-runs', 'benchmark'], review: ['story', 'origin'],
}
const visitLesson = (screen: string, lesson: Lesson) => featureLessons[screen]?.includes(lesson)

function HomeTips({ home, quiet }: { home: string | null; quiet: boolean }) {
  const [session] = useState(() => openSession(home))
  const [card, show] = useState<Opportunity | null>(null)
  const [covered, cover] = useState(occupied)
  const blocked = useView(s => s.canvasEngaged || !!s.veil || s.spotlight)
  const drafting = useChat(s => Boolean(s.draft.text || s.draft.attachments.length))
  const reply = useReportReply(s => s.report)
  const options = useOpportunities(home)
  const still = useStill()
  const stillCard = useRef<Opportunity | null>(null)
  if (still) stillCard.current = card
  const handoff = useRef(0)
  const [visit, setVisit] = useState<{ screen: string; number: number } | null>(null)
  const available = quiet && !covered && !blocked && !drafting && !reply

  useEffect(() => {
    const practice = (lesson: Lesson, subject?: string) => {
      const host = hostStore.getState()
      if (!home || host.home !== home || !isLive(host) || session.used.has(lesson)) return
      session.practice(lesson, subject)
      saveSession(home, session)
    }
    const detach = useReportReply.subscribe(({ report }, prev) => {
      if (report && report !== prev.report && report.kind !== 'routine') practice(report.kind === 'item' ? 'discuss' : 'report-reply')
    })
    if (typeof document === 'undefined') return detach
    let frame = 0
    const check = () => cover(occupied())
    // The host mirror flushes its latest snapshot on foreground. Spend that batch while covered.
    const visibility = () => {
      cancelAnimationFrame(frame)
      cover(true)
      if (!document.hidden) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(check) })
    }
    // A deliberate move from a feature into chat is a new occasion to explain that feature.
    // Ending a turn, clearing text, closing a dialog or waiting out another tip is not a visit.
    const returned = (event: FocusEvent) => {
      if (session.current || !event.isTrusted || !(event.target instanceof Element) || !event.target.matches('[data-chat-side] textarea') ||
          !(event.relatedTarget instanceof Element) || !event.relatedTarget.closest('[data-canvas-screen]') || occupied()) return
      setVisit({ screen: useView.getState().screen, number: ++handoff.current })
    }
    document.addEventListener('focusin', returned)
    const used = (event: Event) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return
      const control = event.target.closest<HTMLElement>('[data-tip-use]')
      if (!control || control.closest(':disabled,[aria-disabled="true"]')) return
      const { tipUse, tipSubject } = control.dataset
      if (isLesson(tipUse)) practice(tipUse, tipSubject)
    }
    const observer = new MutationObserver(records => {
      if (records.some(r => r.type === 'attributes' || [...r.addedNodes, ...r.removedNodes].some(n => n instanceof Element && (n.matches(DIALOG) || n.querySelector(DIALOG))))) check()
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal', 'open'] })
    document.addEventListener('visibilitychange', visibility)
    document.addEventListener('click', used, true)
    check()
    return () => {
      detach()
      cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('focusin', returned)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('click', used, true)
    }
  }, [home, session])

  useLayoutEffect(() => {
    const before = session.seen.size
    const returning = visit && visit.screen === useView.getState().screen
    const evidence = returning ? options.map(o => visitLesson(visit.screen, o.lesson) ? { ...o, key: JSON.stringify([o.key, visit.number]) } : o) : options
    const next = session.observe(evidence, available && !occupied())
    if (session.seen.size !== before) saveSession(home, session)
    show(next)
  }, [session, home, available, options, visit])

  const close = useCallback(() => {
    if (card) session.end(card)
    show(session.current)
  }, [card, session])

  useEffect(() => {
    if (!card) return
    const timer = setTimeout(close, READ_MS)
    return () => clearTimeout(timer)
  }, [card, close])

  if (!card) return null
  const caption = card.dream ? 'Tip · From a dream' : 'Tip'
  const Icon = card.dream ? Moon : Compass
  return <aside key={card.lesson} data-arrives={still || stillCard.current === card ? undefined : true} data-ui-home-tip={card.lesson} aria-label={caption} className="composer-tip col-span-2 row-start-1 mb-1">
    <div title={`Find this guidance again in ${keyLabel('⌘K')} search`} className="mb-1.5 flex items-center gap-1.5 px-1 text-sm font-medium text-muted-foreground"><Icon size={15} aria-hidden="true" />{caption}</div>
    <div className="relative w-full rounded-lg border border-[color-mix(in_oklab,var(--hb-accent)_30%,var(--hb-border))] bg-[color-mix(in_oklab,var(--hb-accent)_8%,var(--hb-surface))] px-4 py-2.5 text-[15px] leading-6 text-foreground">
      <svg aria-hidden="true" focusable="false" className="tip-perimeter pointer-events-none absolute inset-0 h-full w-full overflow-visible" fill="none" stroke="var(--hb-accent)" strokeLinecap="round" style={{ animationDuration: `${READ_MS}ms` }}>
        <rect className="tip-trail" width="100%" height="100%" rx="7" pathLength="1" /><rect className="tip-wake" width="100%" height="100%" rx="7" pathLength="1" /><rect className="tip-spark" width="100%" height="100%" rx="7" pathLength="1" />
      </svg>
      <span aria-hidden="true" className="tip-ember" style={{ animationDuration: `${READ_MS}ms` }}><i /><i /><i /></span>
      <p className="min-w-0 break-words pr-7">{lessons[card.lesson].text}</p>
      <button type="button" aria-label="Close tip" data-ui-home-guide="close" onClick={close} className="absolute right-2 top-2 grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  </aside>
}
