import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { runningAgents } from '@/app/running-agents.ts'
import { listedAgents } from '@/features/hobkins/list.ts'
import { useSettings } from '@/features/settings/store.ts'
import { followReviewList, reviewListOwner } from '@/features/work/review-list-follow.ts'
import { SAMPLE_REVIEW_LIST } from '@/features/work/sample-reviews.ts'
import { keepEachEqual, sameAgentsQuietly } from '@/lib/host/frame.ts'
import { runCommand, useHasHost, useHost, useListHostKept } from '@/lib/host/index.ts'
import { atWorkOf, keepSections, reviewsOf, type AgentLike, type AgentRow, type ProjectPage, type ProjectReviews } from './model.ts'
import { askForGuide, type GuideRead, type GuideSaid } from './run-guide.ts'
import { sampleGuideAsked, sampleRunGuide } from './sample.ts'

/** How a project's page reads what changes on its own clock: its agents, its AI reviews and its run guide. */

const NO_AGENTS: AgentLike[] = []

/**
 * This project's work agents, the ones waiting for the user first. The selection is this project's agents alone, each
 * kept while it says the same apart from its latest words, so another project's agent, or a word streamed here, draws
 * nothing again. Without a host, the frame's sample agents.
 */
export function useProjectAgents(slug: string): AgentRow[] {
  const live = useHasHost()
  const hosted = useListHostKept(
    (state) => (live ? (listedAgents(state.snapshot) as AgentLike[]).filter((agent) => agent.kind === 'work' && agent.project === slug) : NO_AGENTS),
    (held, next) => keepEachEqual(held, next, sameAgentsQuietly) as AgentLike[],
  )
  // The sample shows as many agents as Settings allows, so its rows are read again when that number changes.
  const limit = useSettings((state) => state.agents)
  return useMemo(() => atWorkOf(live ? hosted : runningAgents(), slug), [live, hosted, limit, slug])
}

/**
 * This project's AI reviews, followed from the host's list (`review.list`) while the page shows. The page draws again
 * only when what this project's part of the list says changed, not on every read of it. Without a host, the sample's.
 */
export function useProjectReviews(live: boolean, slug: string): ProjectReviews | null {
  const owner = reviewListOwner(useHost((state) => state.home), useHost((state) => state.epoch))
  const [held, setHeld] = useState<{ owner: string; slug: string; said: string; reviews: ProjectReviews } | null>(null)

  useEffect(() => {
    if (!live) return
    const follow = followReviewList({
      owner,
      fast: true,
      onList: (list) => {
        const reviews = reviewsOf(list, slug)
        const said = JSON.stringify(reviews)
        setHeld((before) => {
          const sameAsBefore = before?.owner === owner && before.slug === slug && before.said === said
          return sameAsBefore ? before : { owner, slug, said, reviews }
        })
      },
      // What was read before stays, and the next turn asks again.
      onError: () => {},
    })
    return () => follow.stop()
  }, [live, owner, slug])

  const sample = useMemo(() => (live ? null : reviewsOf(SAMPLE_REVIEW_LIST, slug)), [live, slug])
  // What was read for another connection or another project is not this page's.
  const followed = held && held.owner === owner && held.slug === slug ? held.reviews : null
  return sample ?? followed
}

/** How often a guide whose look waits or runs is read again, until it is done. */
const GUIDE_AGAIN_MS = 5_000

/** The run guide's button as the page and Try it press it: under way, what hobkin said to the last press, and the press. */
export interface GuideControl {
  pressing: boolean
  said: GuideSaid | null
  press: () => void
  retry: () => void
}

/** A guide as read for one host and project, with its JSON, so a read that says the same draws nothing again. */
interface HeldGuide {
  home: string | null
  slug: string
  json: string
  read: GuideRead
}

/** The last press of the button, for one host and project: on its way, or what hobkin answered. */
interface GuidePress {
  home: string | null
  slug: string
  pressing: boolean
  said: GuideSaid | null
}

const READING: GuideRead = { state: 'reading' }
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * A code project's run guide (`work.guide.read`), read while `wanted`, again after each press, and every five seconds
 * while its guide look waits or runs. The press files the look (`work.guide.write`) and keeps hobkin's line or refusal.
 * What was read for another host or project is not this one's. Without a host, the sample's, where a press marks it queued.
 */
export function useRunGuide(live: boolean, slug: string, wanted: boolean): { read: GuideRead; control: GuideControl } {
  const home = useHost(state => JSON.stringify([state.home, state.epoch]))
  const writing = useRef<symbol | null>(null)
  const [held, setHeld] = useState<HeldGuide | null>(null)
  const [turn, setTurn] = useState(0)
  const [press, setPress] = useState<GuidePress | null>(null)
  const [sampleQueued, setSampleQueued] = useState<string | null>(null)

  useEffect(() => {
    setHeld(null)
    setPress(null)
    return () => { writing.current = null }
  }, [home, slug, live, wanted])

  useEffect(() => {
    if (!live || !wanted) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const keep = (read: GuideRead) => {
      if (!current) return
      setHeld(before => {
        const last = before?.home === home && before.slug === slug ? before : null
        const next = read.state === 'failed' && last?.read.guide ? { ...read, guide: last.read.guide } : read
        const json = JSON.stringify(next)
        return last?.json === json ? last : { home, slug, json, read: next }
      })
    }
    runCommand('work.guide.read', { slug }).then(
      guide => {
        if (!current) return
        if (guide.slug !== slug) return keep({ state: 'failed', error: 'The project changed. Read the guide again.' })
        keep({ state: 'read', guide })
        // Start the next delay only after this read resolved. A slow host never has two reads in flight.
        if (guide.pending !== null) timer = setTimeout(() => setTurn(count => count + 1), GUIDE_AGAIN_MS)
      },
      (error: unknown) => keep({ state: 'failed', error: messageOf(error) }),
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [live, wanted, home, slug, turn])

  const sample = useMemo<GuideRead | null>(() => {
    if (live) return null
    const guide = sampleRunGuide(slug, Date.now())
    return { state: 'read', guide: sampleQueued === slug ? { ...guide, pending: 'queued' } : guide }
  }, [live, slug, sampleQueued])
  // What was read for another host or another project is not this one's.
  const heldHere = held && held.home === home && held.slug === slug ? held.read : null
  const read = sample ?? heldHere ?? READING

  const reread = useCallback(() => {
    setHeld(before => {
      if (before?.home !== home || before.slug !== slug) return before
      return { home, slug, json: '', read: { state: 'reading', guide: before.read.guide } }
    })
    setTurn(count => count + 1)
  }, [home, slug])

  const pressHere = press && press.home === home && press.slug === slug ? press : null
  const pressing = Boolean(pressHere?.pressing)
  const control = useMemo<GuideControl>(
    () => ({
      pressing,
      said: pressHere?.said ?? null,
      retry: () => {
        if (read.state === 'failed' && wanted && !pressing) reread()
      },
      press: () => {
        if (writing.current || pressing || !wanted || read.state !== 'read' || read.guide.pending || read.guide.refused) return
        const owner = Symbol(slug)
        writing.current = owner
        setPress({ home, slug, pressing: true, said: null })

        const write = live
          ? () => runCommand('work.guide.write', { slug })
          : async () => {
              setSampleQueued(slug)
              return { message: sampleGuideAsked(slug) }
            }
        void askForGuide(write).then((said) => {
          if (writing.current !== owner) return
          writing.current = null
          setPress({ home, slug, pressing: false, said })
          if (live) reread()
        })
      },
    }),
    [pressing, pressHere?.said, home, slug, live, wanted, read, reread],
  )
  return { read, control }
}

/** Keeps the sections of `page` that say the same as the page last drawn. */
export function useKeptPage(page: ProjectPage): ProjectPage {
  const drawn = useRef(page)
  const kept = keepSections(drawn.current, page)
  useEffect(() => {
    drawn.current = kept
  })
  return kept
}
