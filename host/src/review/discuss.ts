import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { conflictKey, conflictRequest, type ConflictRequest } from '#shared/review/conflict.ts'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import { Unavailable, type HostHandlers } from '../commands.ts'
import { codeHostWords, fill, readPromptFile, titled, untrustedInline } from './agent-prompt.ts'
import { assessmentFolder } from './assessment.ts'
import type { Reviews } from './reviews.ts'

/**
 * The review's own agent (086-review-rework): a durable Hobkin started for a review the first time the user discusses
 * it, on the high tier, with the brief in `discuss.md`. It hears only this review. The home keeps which Hobkin is each
 * review's, so a restart keeps it. A verdict that ends the review for now ends the agent, and discussing the review
 * again reopens the same Hobkin, with its history.
 */

/** What this host knows of a review's change. A fact it does not have is null. */
export interface DiscussFacts {
  title: string
  /** The repository by name: `owner/repo` for a pull request, the project's name for Hobkin's own change. */
  repository: string
  /** The repository's folder on this Mac, or null when there is none. */
  folder: string | null
  branch: string | null
  /** The commit the change starts from, and the commit it is at now. */
  start: string | null
  head: string | null
  /** The branch it merges into. */
  base: string | null
  /** Hobkin's own finished change, the user's own pull request, or another author's pull request. */
  kind: 'own' | 'mine' | 'other'
  /** The pull request, with the named code host it is on: none for GitHub's. */
  pull?: { number: number; address: string; author: string | null; host?: string }
}

export interface DiscussSeat {
  /** The host's root, where it keeps review state: the record is `client/reviews/agents.json` in it. */
  root: string
  /** What the review's change is. Throws, with the reason, for a review Hobkin does not know. */
  facts: (id: string) => Promise<DiscussFacts>
  /** Starts a durable Hobkin on the high tier in `cwd`, with `text` as its first message. */
  start: (hobkin: { cwd: string; title: string; text: string }) => Promise<{ id: string }>
  /** Reads a Hobkin that is there. Throws for one that has ended or is gone. */
  read: (hobkin: string) => Promise<unknown>
  /** Opens a conversation from History by its History id, an ended Hobkin's too. Throws for one that is gone. */
  history: (id: string) => Promise<unknown>
  /** Opens an ended Hobkin again, with its history. Starts no turn. */
  reopen: (hobkin: string) => Promise<unknown>
  /** Tells a Hobkin that is there the user's words. */
  say: (hobkin: string, text: string) => Promise<unknown>
  /** Ends a Hobkin that is there: its turn stops, and its conversation stays. */
  end: (hobkin: string) => Promise<unknown>
}

type Agent = NonNullable<ReviewStatus['agent']> & { recovery?: string }
const forcePushPrompt = readPromptFile(new URL('./force-push.md', import.meta.url))
const recoveryPrompt = readPromptFile(new URL('./recover-conflict.md', import.meta.url))

const template = readPromptFile(new URL('./discuss.md', import.meta.url))
const NOT_KNOWN = 'not known to Hobkin: work it out with git'

/**
 * Where the scouts of a large change keep their answers: `scouts.json` beside its change review, in the folder of the
 * commit it is at (`packages/change-review/src/pipeline.ts`).
 */
function scoutsFile(root: string, id: string, head: string | null): string {
  const target = targetOfReviewId(id)
  return target && head ? join(assessmentFolder(root, target, head), 'scouts.json') : NOT_KNOWN
}

/** The brief a review's agent starts with, for the review kept in the home at `root`, with every place filled. */
export function discussBrief(id: string, facts: DiscussFacts, root: string): string {
  const known = (value: string | null) => (value == null ? NOT_KNOWN : untrustedInline(value))
  const host = codeHostWords(facts.pull)
  const pull = facts.pull
    ? fill(template.part('pull'), {
        number: String(facts.pull.number),
        address: untrustedInline(facts.pull.address),
        author: facts.pull.author ? untrustedInline(facts.pull.author) : `an author ${host} did not name`,
      })
    : template.part('no pull')
  const whose = facts.kind === 'own' && facts.pull ? 'own with pull' : facts.kind
  const ending = template.part(whose)
  return fill(template.main, {
    id,
    title: untrustedInline(facts.title),
    repository: untrustedInline(facts.repository),
    folder: facts.folder ?? NOT_KNOWN,
    branch: known(facts.branch),
    head: known(facts.head),
    start: known(facts.start),
    base: known(facts.base),
    scouts: scoutsFile(root, id, facts.head),
    pull,
    host,
    ending,
  })
}

/** Keep the PR or commit visible in the agents list even when a long change title is truncated. */
function discussTitle(id: string, facts: DiscussFacts): string {
  const target = targetOfReviewId(id)
  const pr = facts.pull?.number ?? (target?.kind === 'pull' ? target.number : undefined)
  const head = facts.head?.slice(0, 7)
  const label = pr !== undefined ? ` PR #${pr}` : head ? ` ${head}` : ''
  return titled(`Review${label}`, facts.title)
}

/** Written in full to a file beside it, then put in place, so a reader never sees half a file. */
function writeWhole(file: string, text: string) {
  const next = `${file}.${process.pid}.next`
  writeFileSync(next, text, { mode: 0o600 })
  renameSync(next, file)
}

/** The records as the home kept them, by review: anything that is not a Hobkin's id and whether it ended is no record. */
function readRecords(file: string): Record<string, Agent> {
  let saved: unknown = null
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // None kept yet, or a file that cannot be read: no review has an agent.
  }
  const records: Record<string, Agent> = {}
  if (typeof saved !== 'object' || saved === null) return records
  const entries: [string, unknown][] = Object.entries(saved)
  for (const [id, agent] of entries) {
    if (typeof agent !== 'object' || agent === null) continue
    if (!('hobkin' in agent) || typeof agent.hobkin !== 'string') continue
    if (!('ended' in agent) || typeof agent.ended !== 'boolean') continue
    records[id] = { hobkin: agent.hobkin, ended: agent.ended,
      ...('recovery' in agent && typeof agent.recovery === 'string' ? { recovery: agent.recovery } : {}) }
  }
  return records
}

/** Where the home keeps which Hobkin is each review's agent. */
const recordsFile = (root: string) => join(root, 'client', 'reviews', 'agents.json')

/** Which Hobkin is each review's agent, and whether it has ended: read from the home once, and written back on each change. */
function agentRecords(root: string) {
  const file = recordsFile(root)
  let kept: Record<string, Agent> | null = null
  const all = () => (kept ??= readRecords(file))
  return {
    of: (id: string): Agent | null => all()[id] ?? null,
    keep(id: string, agent: Agent) {
      kept = { ...all(), [id]: agent }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeWhole(file, JSON.stringify(kept))
    },
  }
}

/** A review by one name however it is written, as a pull request's page or in another case. */
function reviewName(id: string): string {
  const target = targetOfReviewId(id)
  return target ? reviewIdOf(target) : id
}

/** The Hobkin that is a review's own agent, as the home keeps it now, or null when the review has none. */
export function reviewAgentOf(root: string, id: string): string | null {
  return readRecords(recordsFile(root))[reviewName(id)]?.hobkin ?? null
}

/** How Make it a stack's facts end their refusal of a change Hobkin does not have. */
const TO_SPLIT = / to split\.$/

/** What the review's change is, with a refusal of a change Hobkin does not have said in a discussion's own words. */
async function factsFor(seat: DiscussSeat, id: string): Promise<DiscussFacts> {
  try {
    return await seat.facts(id)
  } catch (error) {
    if (!(error instanceof Unavailable) || !TO_SPLIT.test(error.message)) throw error
    throw new Unavailable(error.message.replace(TO_SPLIT, ' to discuss.'))
  }
}

/** Whether `work` ends well. */
async function succeeds(work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work()
    return true
  } catch {
    return false
  }
}

/**
 * `review.discuss` and `review.discuss-end`. It also gives the reviews their agents, so each review's status says its
 * agent, and a verdict that ends the review for now, or a removal, ends it.
 */
export function discussHandlers(reviews: Pick<Reviews, 'useAgents' | 'notify' | 'operatorPreparation' | 'status'>, seat: DiscussSeat): Pick<HostHandlers, 'review.discuss' | 'review.discuss-end'> {
  const records = agentRecords(seat.root)
  const keep = (id: string, agent: Agent) => {
    records.keep(id, agent)
    reviews.notify()
  }
  /** Each review's asks in turn, so two at once start one agent and an end waits for a start under way. */
  const turns = new Map<string, Promise<void>>()
  const inTurn = <T>(id: string, work: (review: string) => Promise<T>): Promise<T> => {
    const review = reviewName(id)
    const done = (turns.get(review) ?? Promise.resolve()).then(() => work(review))
    const settled = done.then(() => {}, () => {})
    turns.set(review, settled)
    void settled.then(() => {
      if (turns.get(review) === settled) turns.delete(review)
    })
    return done
  }

  /** Where a Hobkin stands: there, ended with its conversation kept in History, or gone. */
  const stateOf = async (hobkin: string): Promise<'live' | 'ended' | 'gone'> => {
    if (await succeeds(() => seat.read(hobkin))) return 'live'
    return (await succeeds(() => seat.history(hobkinAgentId(hobkin)))) ? 'ended' : 'gone'
  }

  // Never turn arbitrary discussion text into authority to update a PR. Re-read both the branch and
  // the permitted action inside this review's serialized turn, even for an agent already in History.
  const recoveryFor = async (id: string, request: ConflictRequest) => {
    const row = await reviews.operatorPreparation(id)
    const facts = await factsFor(seat, id)
    const live = conflictRequest(reviews.status(id), row.base, request.forcePush)
    const pull = facts.pull && targetOfReviewId(facts.pull.address)
    if (!live || conflictKey(live) !== conflictKey(request) || row.active || row.stale || !row.current() ||
      row.head !== request.head || facts.head !== request.head || facts.base !== request.base || !facts.folder || !facts.branch ||
      facts.branch === request.base || (request.forcePush && (request.forcePush.branch !== facts.branch || facts.start !== row.base)) ||
      facts.kind === 'other' || (facts.pull && pull?.kind !== 'pull') ||
      (pull ? reviewIdOf(pull) : null) !== request.pull) {
      throw new Unavailable('This review or its branch changed, is busy, or is not yours. Refresh the review before trying again.')
    }
    if (live.forcePush) {
      const scope = JSON.stringify({ id, repository: facts.repository, ...live })
      return { facts, words: forcePushPrompt.main + '\n' + scope }
    }
    const scope = JSON.stringify({ id, branch: facts.branch, ...live })
    return { facts, words: fill(recoveryPrompt.main, { id, scope, update: recoveryPrompt.part(live.pull ? 'pull' : 'local') }) }
  }

  const discuss = async (id: string, text: string | undefined, recovery?: ConflictRequest) => {
    if (recovery && text !== undefined) throw new Unavailable('Choose a recovery action or send a message, not both.')
    const kept = records.of(id)
    const state = kept ? await stateOf(kept.hobkin) : 'gone'
    const key = recovery && conflictKey(recovery)
    if (key && kept?.recovery === key && state === 'live' && !kept.ended) {
      return { hobkin: kept.hobkin, started: false, reopened: false, sent: false }
    }
    const update = recovery ? await recoveryFor(id, recovery) : null
    const words = update?.words ?? (text?.trim() ? text : undefined)
    if (!kept || state === 'gone') {
      const facts = update?.facts ?? await factsFor(seat, id)
      const brief = discussBrief(id, facts, seat.root)
      const started = await seat.start({
        cwd: facts.folder ?? '~',
        title: discussTitle(id, facts),
        text: words === undefined ? brief : `${brief}\n\n${words}`,
      })
      keep(id, { hobkin: started.id, ended: false, ...(key ? { recovery: key } : {}) })
      return { hobkin: started.id, started: true, reopened: false, sent: words !== undefined }
    }

    const { hobkin } = kept
    if (state === 'ended') await seat.reopen(hobkin)
    if (state === 'ended' || kept.ended) keep(id, { hobkin, ended: false })
    if (words !== undefined) await seat.say(hobkin, words)
    if (key) keep(id, { hobkin, ended: false, recovery: key })
    return { hobkin, started: false, reopened: state === 'ended', sent: words !== undefined }
  }

  /** Ends the review's agent when it is there. The record stays, so discussing the review again reopens it. */
  const finish = async (id: string) => {
    const kept = records.of(id)
    if (!kept) return { ended: false }
    const live = await succeeds(() => seat.read(kept.hobkin))
    if (live) await seat.end(kept.hobkin)
    if (!kept.ended) keep(id, { hobkin: kept.hobkin, ended: true })
    return { ended: live }
  }

  reviews.useAgents({
    of: (id) => records.of(reviewName(id)),
    end: (id) => inTurn(id, finish),
  })

  return {
    'review.discuss': ({ id, text, recovery }) => inTurn(id, (review) => discuss(review, text, recovery)),
    'review.discuss-end': ({ id }) => inTurn(id, finish),
  }
}
