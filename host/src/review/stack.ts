import { Unavailable, type HostHandlers } from '../commands.ts'
import { codeHostWords, fill, oneAgentAtATime, readPromptFile, safeGitArg, titled, untrustedInline } from './agent-prompt.ts'

/**
 * Make it a stack (060-make-it-a-stack). Hobkin's code plans nothing: it gathers what it knows of the change, fills the
 * prompt in `stack.md`, and starts one agent on the max tier to do the split.
 */

/** What this host knows of a review's change. A fact it does not have is null. */
export interface StackFacts {
  title: string
  /** The repository by name: `owner/repo` for a pull request, the project's name for Hobkin's own change. */
  repository: string
  /** The repository's folder on this Mac, or null when there is none. */
  folder: string | null
  merged: boolean
  /** The commit the change starts from, and the commit it is at now. */
  start: string | null
  head: string | null
  branch: string | null
  /** Hobkin's own finished change, the user's own pull request, or another author's pull request. */
  kind: 'own' | 'mine' | 'other'
  /** For Hobkin's own change: its Work project. */
  project?: string
  /** The pull request it is, or the one Hobkin's own change opened. */
  pull?: StackPull
}

/** A change's pull request, as the stack agent is told of it. */
export interface StackPull {
  number: number
  address: string
  author: string | null
  /** The named code host it is on: none for GitHub's. */
  host?: string
  /**
   * For a named code host: where its head is fetched from by hand, and by which ref (`pullHeadFetch`), or null when
   * Hobkin cannot say. A GitHub pull request's head is GitHub's own ref from `origin`.
   */
  fetch?: { remote: string; ref: string } | null
}

/** How the agent fetches a pull request's head that is not in the repository yet, in the prompt's words. */
function fetchWords(pull: StackPull): string {
  if (!pull.host) return fill(part('fetch'), { remote: 'origin', ref: `pull/${pull.number}/head` })
  if (pull.fetch && safeGitArg(pull.fetch.remote) && safeGitArg(pull.fetch.ref)) {
    return fill(part('fetch'), pull.fetch)
  }
  return fill(part('fetch unknown'), { host: codeHostWords(pull) })
}

export interface StackSeat {
  /** What the review's change is. Throws, with the reason, for a review Hobkin does not know. */
  facts: (id: string) => Promise<StackFacts>
  /** Starts a durable Hobkin on the max tier in `cwd` with `text` as its first message. */
  start: (hobkin: { cwd: string; title: string; text: string }) => Promise<{ id: string; run: string | null }>
  /** Whether that Hobkin is still there: not ended. */
  exists: (hobkin: string) => Promise<boolean>
}

const template = readPromptFile(new URL('./stack.md', import.meta.url))
const part = template.part

const NOT_KNOWN = 'not known to Hobkin: work it out with git'

/** The prompt for a change, with every place filled. */
export function stackPrompt(facts: StackFacts): string {
  const known = (value: string | null) => (value == null ? NOT_KNOWN : untrustedInline(value))
  const host = codeHostWords(facts.pull)
  const pull = facts.pull
    ? fill(part('pull'), { number: String(facts.pull.number), address: untrustedInline(facts.pull.address), author: facts.pull.author ? untrustedInline(facts.pull.author) : `an author ${host} did not name`, fetch: fetchWords(facts.pull) })
    : part('no pull')
  const ending = fill(part(facts.kind), { project: untrustedInline(facts.project ?? '', 128) })
  return fill(template.main, {
    title: untrustedInline(facts.title),
    repository: untrustedInline(facts.repository),
    folder: facts.folder ?? NOT_KNOWN,
    start: known(facts.start),
    head: known(facts.head),
    branch: known(facts.branch),
    pull,
    host,
    ending,
  })
}

const MERGED = 'This change has merged, so there is nothing to split.'

/** The title the agent gets: "Stack: <the change's title>", cut to the title's limit. */
export const stackTitle = (title: string): string => titled('Stack', title)

export function stackService(seat: StackSeat) {
  const oneAtATime = oneAgentAtATime(seat.exists)

  const begin = async (id: string, exact?: { head: string; base: string; guard: () => Promise<void>; assertCurrent: () => void }) => {
    const facts = await seat.facts(id)
    if (facts.merged) throw new Unavailable(MERGED)
    if (!facts.folder) throw new Unavailable(`Hobkin needs the repository ${facts.repository} on this Mac to make a stack, and has no folder for it.`)
    if (exact) {
      if (facts.head !== exact.head) throw new Unavailable('The stack change moved since approval.')
      await exact.guard()
      exact.assertCurrent()
      facts.start = exact.base
    }
    return seat.start({ cwd: facts.folder, title: stackTitle(facts.title), text: stackPrompt(facts) })
  }

  return {
    handlers: { 'review.stack': ({ id }) => oneAtATime(id, () => begin(id)) } satisfies Pick<HostHandlers, 'review.stack'>,
    exact: (id: string, head: string, base: string, guard: () => Promise<void>, assertCurrent: () => void) => oneAtATime(id, () => begin(id, { head, base, guard, assertCurrent })),
  }
}

export function stackHandlers(seat: StackSeat): Pick<HostHandlers, 'review.stack'> { return stackService(seat).handlers }
