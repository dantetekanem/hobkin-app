/**
 * The review's own agent, as the window holds it (086-review-rework): which reviews have their agent open beside them,
 * which hobkin each one's agent is, and what the last ask to it did. The host keeps which hobkin is a review's
 * (`review.discuss`), across restarts. The window keeps only what it shows: a review whose agent the user opened shows
 * it again when they come back to the review, until the user explicitly closes it or a verdict ends it.
 */
import { create } from 'zustand'
import { useView } from '@/app/view-store.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import type { ConflictRequest } from '#shared/review/conflict.ts'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'

/** What `review.discuss` answers: the review's hobkin, and whether it was started, reopened, or told the words. */
export interface DiscussResult {
  hobkin: string
  started: boolean
  reopened: boolean
  sent: boolean
}

/** Asks the host to open the review's agent, and to tell it `text` when given. */
export type DiscussCommand = (name: 'review.discuss', args: { id: string; text?: string; recovery?: ConflictRequest }) => Promise<DiscussResult>

/** One review's agent, as the window last heard of it. */
export interface ReviewAgent {
  /** The durable hobkin that is the review's agent, once the host named it. */
  hobkin: string | null
  /** It shows beside the review. */
  open: boolean
  /** An ask to the host is under way. */
  busy: boolean
  /** Why the last ask did not go, until the next one. */
  error: string | null
}

const NONE: ReviewAgent = { hobkin: null, open: false, busy: false, error: null }

interface AgentState {
  agents: Readonly<Record<string, ReviewAgent>>
  /** The review's agent as it stands, or one it does not have yet. */
  of(review: string): ReviewAgent
  /**
   * Opens the review's agent beside it, started or reopened by the host when it has to, and tells it `text` when there
   * is any. True once the host has the words, or has the agent open when there were none.
   */
  discuss(review: string, command: DiscussCommand, request?: string | ConflictRequest): Promise<DiscussResult | null>
  /** The host named the review's agent, as a review's status does after a restart. */
  know(review: string, hobkin: string | null): void
  /** Changes the pane alone, e.g. after a verdict whose host has already ended the agent. */
  setOpen(review: string, open: boolean): void
  /** Closes the pane and ends only this review’s durable agent, even if its start is pending. */
  close(review: string): Promise<void>
}

export const useReviewAgent = create<AgentState>()((set, get) => {
  const change = (review: string, part: Partial<ReviewAgent>) =>
    set((state) => ({ agents: { ...state.agents, [review]: { ...(state.agents[review] ?? NONE), ...part } } }))
  return {
    agents: {},
    of: (review) => get().agents[review] ?? NONE,
    discuss: async (review, command, request) => {
      const words = typeof request === 'string' ? request.trim() : undefined
      change(review, { busy: true, error: null, open: true })
      try {
        const done = await command('review.discuss', { id: review, ...(typeof request === 'object' ? { recovery: request } : words ? { text: words } : {}) })
        change(review, { hobkin: done.hobkin, busy: false })
        return done
      } catch (error) {
        change(review, { busy: false, error: error instanceof Error ? error.message : String(error) })
        return null
      }
    },
    know: (review, hobkin) => {
      if (get().of(review).hobkin === hobkin) return
      change(review, { hobkin })
    },
    close: async (review) => {
      const target = targetOfReviewId(review)
      const canonical = target ? reviewIdOf(target) : review
      get().setOpen(review, false)
      if (canonical !== review) get().setOpen(canonical, false)
      if (!hostStore.getState().home || !target) return
      try {
        await runCommand('review.discuss-end', { id: canonical })
      } catch (error) {
        // The toasts load only to say this: they draw into the page as they load, and the view store, which every
        // screen loads, brings this store with it.
        const { toast } = await import('sonner')
        toast.error(error instanceof Error ? error.message : String(error))
      }
    },
    setOpen: (review, open) => {
      if (get().of(review).open === open) return
      change(review, { open, ...(open ? {} : { error: null }) })
    },
  }
})

/** Whether the review on screen has its agent open beside it: the window then gives the whole chat's place to it. */
export const agentShownFor = (review: string | null, agents: AgentState['agents']): boolean => review != null && agents[review]?.open === true

/**
 * Whether the window shows the open review with its agent beside it. The right side then grows over the whole chat, as
 * for a durable hobkin's split, and the chat steps out from under the agent (Canvas.tsx, ChatDim.tsx).
 */
export function useAgentBesideReview(): boolean {
  const review = useView((view) => (view.screen === 'review' ? view.openReview : null))
  return useReviewAgent((state) => agentShownFor(review, state.agents))
}
