import type { NoteEntry } from '#shared/review/notes.ts'
import { IDLE_STATUS, type OpenedReview, type ReviewLanding, type ReviewNotes, type ReviewStatus, type VerdictPreview } from '#shared/review/status.ts'
import type { Review, ReviewSource } from '#shared/review/types.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import type { ReviewCommands } from '../loader.ts'
import { SAMPLE_HOBKIN_SCORES, sampleChangeNeeds } from '../sample/needs.ts'
import type { VerdictCommands } from '../verdict.ts'

/**
 * A made-up host for the sample finished change, so a window shows how a finished change lands, with nothing sent
 * anywhere (spec 032). A clean merge keeps the reviewed head, even when reopened.
 */

/** The sample finished change: the review every sample card of the Work screen opens. */
export const SAMPLE_CHANGE = 'sample'
const INTO = 'main'
const PREPARED_AT = '2026-11-12T16:00:00.000Z'
/** What a preview answers for the second click. A sample sends nothing, so it checks nothing. */
const CONFIRM = '0'.repeat(64)
const NOTHING_SENT = 'Sample: nothing is sent from here.'
interface Sample {
  landing: ReviewLanding | null
  notes: ReviewNotes
}

/** The sample finished change's host, one for the window. `clock` is in milliseconds; tests pass their own. */
export function sampleLandings(clock: () => number = Date.now) {
  const samples = new Map<string, Sample>()
  const sampleOf = (id: string): Sample => {
    const known = samples.get(id)
    if (known) return known
    const sample: Sample = { landing: null, notes: { entries: [], draft: null } }
    samples.set(id, sample)
    return sample
  }
  /** The commands for one sample review. `windowNotes` reads the notes the window keeps for it, which are the window's own. */
  return (id: string, source: ReviewSource, windowNotes?: (review: Review) => ReviewNotes): ReviewCommands & VerdictCommands => {
    const statusOf = async (): Promise<ReviewStatus> => {
      const { change } = await source.getReview(id)
      const { landing } = sampleOf(id)
      return {
        ...IDLE_STATUS(id),
        state: 'ready',
        head: change.head,
        preparedAt: PREPARED_AT,
        // The review's own ratings at the commit it was built for, and hobkin's own scored run's.
        needs: [sampleChangeNeeds(change.head)],
        scores: SAMPLE_HOBKIN_SCORES,
        ...(landing ? { landing } : {}),
      }
    }
    const previewOf = (verdict: Verdict, head: string): VerdictPreview => {
      const { landing } = sampleOf(id)
      if (landing) return { verdict, lines: [landing.message!], confirm: CONFIRM }
      if (verdict !== 'approve-merge') return { verdict, lines: [NOTHING_SENT], confirm: CONFIRM }
      const lines = [
        `Merge the reviewed commit into ${INTO} locally.`,
        `At commit ${head.slice(0, 7)}, the one this review was built from.`,
        NOTHING_SENT,
      ]
      return { verdict, lines, confirm: CONFIRM }
    }

    return (async (name: string, args: { fileId?: string; entries?: NoteEntry[]; draft?: ReviewNotes['draft']; verdict?: Verdict; head?: string }) => {
      const sample = sampleOf(id)
      switch (name) {
        case 'review.status':
        case 'review.prepare':
          return statusOf()
        case 'review.get': {
          const review = await source.getReview(id)
          return {
            review,
            notes: windowNotes?.(review) ?? sample.notes,
            status: await statusOf(),
            assessment: (await source.getAssessment?.(id)) ?? null,
          } satisfies OpenedReview
        }
        case 'review.file':
          return source.getFile(id, args.fileId ?? '')
        case 'review.notes':
          sample.notes = { entries: args.entries ?? [], draft: args.draft ?? null }
          return { ok: true }
        case 'review.preview': {
          const head = args.head ?? (await source.getReview(id)).change.head
          return previewOf(args.verdict ?? 'approve', head)
        }
        case 'review.verdict': {
          if (sample.landing) return { message: sample.landing.message }
          if (args.verdict !== 'approve-merge') return { message: NOTHING_SENT }
          const { head } = (await source.getReview(id)).change
          if (args.head && args.head !== head) throw new Error('Review the latest commit first.')
          const message = `Merged into ${INTO} at ${head.slice(0, 7)}.`
          sample.landing = { state: 'merged', sha: head, at: new Date(clock()).toISOString(), into: INTO, message }
          return { message }
        }
        case 'review.remove':
          return { id, removed: true }
        default:
          throw new Error(`A sample review has no ${name}.`)
      }
    }) as ReviewCommands & VerdictCommands
  }
}

const landings = sampleLandings()

/**
 * The made-up host of the sample finished change, for a review that is not live. A live review's commands are always
 * the connected host's own: it never gets these, whatever it is called.
 */
export function sampleLanding(id: string, live: boolean, source: ReviewSource, windowNotes?: (review: Review) => ReviewNotes): (ReviewCommands & VerdictCommands) | null {
  return !live && id === SAMPLE_CHANGE ? landings(id, source, windowNotes) : null
}
