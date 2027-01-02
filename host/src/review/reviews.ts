/**
 * Change Review in the host: reviews prepared in the background, kept as artifacts in the home, and opened at once.
 *
 * A review is prepared once for each commit of its change. The host reads the change and owns every code range: it
 * draws the graph and checks it before anyone sees it. Then the change review (spec 032) runs on it, for a finished
 * change and a pull request alike, and once that is ready the review is told as its units. A change that moves to a
 * new commit gets a new review, and the old one stays where it was. Specs: 005-review-model, 009-review-notes, 032.
 */
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import type { ChangeScores, Grade, StackPlace } from '#shared/protocol/work.ts'
import { agentMessage } from '#shared/agent-message.ts'
import { CLIENT_PRODUCER_VERSION } from '../producer-version.ts'
import { completeReview, draftReview } from '#shared/review/prepare.ts'
import { pullUrl, reviewIdOf, targetOfReviewId, type NamedCodeHost, type ReviewTarget } from '#shared/review/ids.ts'
import { detached as detachedNotes, draftKeyOf, draftMatches, draftRevisionKey, foldNotes, type Note, type NoteEntry, type NoteIntent, type NoteTarget } from '#shared/review/notes.ts'
import { deployOf, deployWhy, type AssessmentLogLine, type AssessmentRequest, type AssessmentStatus, type ReviewSuggestion } from '#shared/review/assessment.ts'
import { unavailableCi, validatedCi, type ReviewCi } from '#shared/review/ci.ts'
import type { ReviewNeeds } from '#shared/review/needs.ts'
import { ratingOf } from './ratings.ts'
import { observations } from './observations.ts'
import { count } from '#shared/review/prose.ts'
import { IDLE_STATUS, resolveGitHubPullOwner, shownAsRow, type MergeAsked, type OpenedReview, type ReviewCursor, type ReviewLanding, type ReviewList, type ReviewListItem, type ReviewNotes, type ReviewPeople, type ReviewRepoLine, type ReviewStatus, type ReviewTurn, type VerdictPreview } from '#shared/review/status.ts'
import { hashLines, lineCount } from '#shared/review/lines.ts'
import type { AnchorSide, Review, ReviewFileContents } from '#shared/review/types.ts'
import { openReview } from '#shared/review/validate.ts'
import { githubApi, type HostApi } from './code-hosts.ts'
import { layerNames, pullLayers } from './pull-layers.ts'
import { checkGrammar, grammarLines, type GrammarAsk, type GrammarResult, type GrammarTexts } from '#shared/review/grammar.ts'
import { askForChanges, closingComment, postedComments, questionsToDiscuss, pullReviewPost, saysNothing, withSuggestions, type PullReviewPost, type PullVerdict, type Verdict } from '#shared/review/verdict.ts'
import { partLines, placeComments, toPlace, type Commentable, type PlacedComment } from '#shared/review/placement.ts'
import { pendingSuggestions, selectedSuggestions } from './suggested-comments.ts'
import { agentPlaces, readCommentable, type PlaceAsk, type ReadSide } from './comment-places.ts'
import { Unavailable } from '../commands.ts'
import { LOG_LINES, pendingSteps, type Assessments } from './assessment.ts'
import { ghText, type GhCall } from './gh.ts'
import type { GitHubRestClient } from './github-client.ts'
import { explicitPullHolds } from 'hobkin/src/cli/work/yolo-pulls.mjs'
import type { MergePlan } from './landing.ts'
import { mergeOfPull, mergeOfView, PULL_VIEW_FIELDS, sameMerge, unreadMerge, type PullMerge } from './pull-merge.ts'
import { BackgroundMergeQueue, FixableMergeError, type AfterFixOutcome, type BackgroundMergeSeat, type MergeFixEnd, type MergeFixFacts } from './merge-queue.ts'
import { fixBrief } from '../../../packages/change-review/src/fix.ts'
import type { HostedChecks } from '../../../packages/change-review/src/types.ts'
import { riskShown, riskStep, type RiskWork } from './risk-fix.ts'
import type { ReviewSource } from './sources.ts'
import type { BuildFailed, Prepared, PullObservation, ReviewStore } from './store.ts'
import { FAILED_WAITS_MS, KEPT_CURRENT, lineOf, type Line, type LineChange } from './turns.ts'
import type { Carried } from './carry.ts'
import type { ReviewLearning } from './learning.ts'
import type { VerdictFacts, VerdictRequest } from './verdict-operator.ts'

/** How often reviewed pull requests not already confirmed open in batched listings are asked of GitHub. */
const SWEEP_EVERY_MS = 15 * 60_000
/** Steady-state fallback cadence for following a PR that is not present in the batched GitHub listing. */
const FOLLOW_PULL_FALLBACK_MS = 15 * 60_000
/** How long the authenticated GitHub viewer login is cached before re-checking `/user`. */
const VIEWER_TTL_MS = 60 * 60_000
/** How long a settled (passed/failed) CI status is reused on interactive opens before revalidating (0 quota on 304). */
const CI_SETTLED_INTERACTIVE_TTL_MS = 5 * 60_000
/** Upper cap on exponential backoff while background polling pending CI checks. */
const PENDING_BACKOFF_MAX_MS = 15 * 60_000

const backoffMs = (attempts: number) => Math.min(PENDING_BACKOFF_MAX_MS, LOOK_AGAIN_MS * 2 ** Math.min(Math.max(0, attempts), 4))
const isTerminalCi = (state: ReviewCi['state']) => state === 'passed' || state === 'failed'

/** Something to prepare in the background, with what says it changed: a change's commit, or when a pull request last changed on GitHub. */
export interface Watched {
  /** A surveyed YOLO candidate's commit. Null observes existing results without admitting a review. */
  reviewHead?: string | null
  /** True when admitted by YOLO mode so it is scheduled ahead of non-YOLO backlog. */
  yolo?: boolean
  id: string
  head?: string | null
  updatedAt?: string | null
  /** For a finished change, what its repository's line weighs (spec 058): its project's name, grade, conflict and when it finished. */
  project?: string
  grade?: Grade | null
  conflict?: boolean | null
  at?: string
  /** For a pull request, when it was opened and when its head commit was committed, as GitHub's list says them. */
  openedAt?: string
  pushedAt?: string
}

/** Why a change an agent works on again is not reviewed now. */
const AT_WORK = 'An agent is working on it again, so its review waits until it finishes.'
/** How often a read of a review is kept in the home, at most: cleaning up allows for that much. */
const READ_KEPT_EVERY_MS = 60 * 60_000
/** A file that is only prose to read: a change made of nothing else has nothing to rate. */
const MARKDOWN = /\.(md|mdx|markdown)$/i

/** What Review again with nothing changed says, before a second press builds it. */
const COSTS_AGAIN = 'Nothing changed since this review: building it again costs a whole review, with its tests and its model calls. Ask again to build it.'
/** How long a first Review again with nothing changed waits for the second press that builds it. */
const AGAIN_WITHIN_MS = 10 * 60_000
/** Why a pull request the background does not watch is not reviewed again by itself: it waits for the user's ask. */
const PULL_ASKED = 'A pull request is reviewed again when you start its review.'
/** A hold before an explicit merge that is only Hobkin's own read failing, as `explicitPullHolds` says it, with what it could not read. */
const UNREAD = /^(.+) could not be read$/
/** How long to wait to read a pull request's merge once more, when its code host was still working it out, as right after a push. */
const MERGE_AGAIN_MS = 5_000
/** How long one read of a pull request's merge may take. */
const MERGE_READ_MS = 15_000
/** Overall deadline when polling GitHub's asynchronous merge endpoint. */
const MERGE_ASYNC_TIMEOUT_MS = 5 * 60_000
/** Maximum interval between asynchronous merge status polls under exponential backoff. */
const MERGE_POLL_MAX_MS = 15_000

/** What a finished change's card says a yes does, from the Work screen (`011-work`). */
export interface ChangeCard {
  /** How its yes lands it: Hobkin's `merge`, `mergePr` or `refreshMerge`. */
  landing: 'merge' | 'mergePr' | 'refreshMerge'
  /** What a yes does, in Hobkin's words. */
  yes: string
  /** Its branch, when it has one. */
  branch: string | null
  /** Its pull request's address, once one is open. */
  pr: string | null
  /** What Hobkin's own scored review gave it. Missing or null when it has none, or the host is older. */
  scores?: ChangeScores | null
  /** The same scores as a review's ratings, by Hobkin, with what is missing and the commit they were made at (spec 058). */
  hobkinNeeds?: ReviewNeeds | null
  /** Where its branch stands against the branch it merges into, as Hobkin's survey has it. */
  code?: ReviewStatus['code']
  stack?: StackPlace | null
}

/** Where a finished change's pull request goes: its GitHub repository as `owner/name`, the branch it merges into, and its own. */
export interface PublishPlan {
  slug: string
  repo: string
  base: string
  branch: string
}

/** Opens a finished change's pull request once the review says yes. */
export interface Publisher {
  /** Where the pull request would go. Throws, with the reason, when the change cannot have one. */
  plan(slug: string, branch: string): Promise<PublishPlan>
  /** Pushes the branch at the reviewed commit and opens the pull request. */
  open(plan: PublishPlan, pull: { head: string; title: string; body: string }): Promise<{ url: string }>
}

export interface ReviewsOptions {
  /** Optional, local-only observations after a confirmed verdict. Never determines whether a verdict is allowed. */
  learning?: Pick<ReviewLearning, 'record' | 'forget'>
  store: ReviewStore
  sources: { change: ReviewSource; pull: ReviewSource }
  /** Hobkin's work actions, for a verdict on a finished change. Throws with the reason while Hobkin is not open. */
  work: () => { workAction(action: string, slug?: unknown, value?: unknown, extra?: unknown): Promise<unknown> }
  /** Registered Work repository (null for a project without one; undefined for an unknown project). */
  projectRepository?: (slug: string) => string | null | undefined
  /** The card of a finished change, or null when Hobkin no longer lists it. */
  card: (slug: string, item: string) => ChangeCard | null
  /** gh, for a verdict on a pull request. A host given none posts nothing. */
  gh?: GhCall
  /** Optional shared GitHub REST client API function (ETag cache, coalescing, concurrency cap, rate-limit circuit breaker). */
  githubApi?: HostApi
  /** Optional shared GitHub REST client exposing breaker/budget checks and rate-limit recording for non-REST `gh` calls. */
  githubClient?: GitHubRestClient
  /** Steady-state fallback cadence for following an open PR absent from batched knownPulls. */
  followPullFallbackMs?: number
  /** The quick model, for fixing the grammar of the user's words before a pull request gets them. A host that asks no models has none. */
  grammar?: GrammarAsk
  /** The mid tier, for an agent that places comments on the lines they are about before a pull request gets them. */
  placement?: PlaceAsk
  /** The API of a pull request on a code host the home names, other than GitHub: null when it can be asked nothing. */
  apiOf?: (target: PullTarget) => HostApi | null
  /**
   * Whether a review may check the change's repository out. One that may not, as a pull request on a host that allows
   * no checkout, gets its map, code, notes and verdict, and no change review. Taken as yes when not given.
   */
  checksOut?: (target: ReviewTarget) => boolean
  /** The code hosts the home names besides GitHub, by name and web address, as the window learns them. */
  namedHosts?: () => NamedCodeHost[]
  /** How a named code host merges, and deletes a branch, as the code host file says. Null where Hobkin has no way there. */
  hostWays?: (target: PullTarget) => HostWays | null
  /** Who a pull request is from, by its author and description, with links to their profiles. */
  peopleOf?: (target: PullTarget, facts: { author: string | null; description: string }) => Promise<ReviewPeople>
  /** Opens a finished change's pull request. A host given none opens none. */
  publish?: Publisher
  /** The commit a change is at now, as the app already knows it without asking anyone. Null when it does not know. */
  head?: (target: ReviewTarget) => string | null
  explicitMerge?: (target: ReviewTarget, head: string) => boolean
  /**
   * Whether a pull request is one a change of Hobkin's opened, wherever that change stands: its review is that change's,
   * so the background never prepares it by itself. Null when it cannot tell now. A host given none prepares any.
   */
  ownPull?: (target: PullTarget) => boolean | null
  onChange?: () => void
  log?: (line: string) => void
  now?: () => number
  /** How long to wait between asks of GitHub for the result of an asynchronous merge. */
  mergePollMs?: number
  /** Overall deadline in milliseconds for polling GitHub's asynchronous merge endpoint (defaults to 5 minutes). */
  mergeAsyncTimeoutMs?: number
  /** A pull request's check runs at a commit, on GitHub or on its named code host, for what its CI says. A host given none reads none on a named host. */
  pullChecks?: (target: PullTarget, head: string, priority?: 'interactive' | 'background') => Promise<HostedChecks>
  /** Optional normalized CI provider, polled independently of review preparation. */
  ciStatus?: (target: ReviewTarget, head: string, pull: PullTarget | null, priority?: 'interactive' | 'background') => Promise<ReviewCi>
  /** How long to wait to read a pull request's merge once more, when its code host was still working it out. */
  mergeAgainMs?: number
  /**
   * The change review (spec 032) of finished changes and pull requests: started once a review's graph is ready, one
   * commit once, and read back when the review opens. A host given none reviews nothing that way, and its reviews keep
   * the host's own steps.
   */
  assessments?: Assessments
  /**
   * A pull request's review the user asked for is ready, on a host with no change reviews. With them, the change review
   * tells it once it is ready instead, and a review the background prepared on its own is not told at all.
   */
  onReady?: (ready: { target: ReviewTarget; review: Review; at: string }) => void
  /** Existing ready notices, including notices of reviews already retired from the lists. */
  readyNoticeIds?: () => Promise<string[]>
  onNoticeMerged?: (id: string) => Promise<void>
  /** Hears that a verdict merged something, a pull request on GitHub or a finished change, so it leaves what the lists show at once. */
  onMerged?: (target: ReviewTarget) => void
  /** What a review is about before its file can say: a finished change's title and project, as the Work screen has them. */
  describe?: (target: ReviewTarget) => { title: string; project: string } | null
  /**
   * Where a finished change stands in Hobkin's own records after a yes: merged, being brought up to date to merge, or
   * neither (null). A change Hobkin no longer lists as finished may simply be merged, which is no error.
   */
  landing?: (target: ChangeTarget) => ReviewLanding | null
  /**
   * How a yes lands a finished change now, from git: straight away when it merges cleanly, brought up to date first only
   * when it conflicts, and at the commit its branch is at now. A host given none lands it the way its card says.
   */
  merging?: (target: ChangeTarget, change: { reviewed: string; current: string; pr: boolean }) => Promise<MergePlan>
  /** The current candidate checkout, not a potentially dirty destination. */
  candidateGap?: (target: ChangeTarget, head: string) => Promise<string | null>
  /**
   * Where Hobkin's own work on a finished change stands, for what Hobkin does when its AI review says risky to deploy
   * (A37 to A39): back at work, finished at a commit with what its run left for the user, or over, and why work mode
   * starts nothing on its project now. A host given none sends no agent back by itself.
   */
  ownWork?: (target: ChangeTarget) => RiskWork | null
  /** How many reviews each repository keeps current (spec 058, 063), as the YOLO rules say, or null for none. Three when it says nothing. */
  keepCurrent?: () => number | null | undefined
  /** The tries to get all five ratings, as the YOLO rules say (spec 063): what a row says it is "of" when a review rates again. Three when it says nothing. */
  ratingTries?: () => number | undefined
  /** Hears a finished change's ratings made at the commit the change is at, once each time they are read: the bridge to Hobkin decides what goes (spec 063). */
  graded?: (target: ChangeTarget, head: string, needs: ReviewNeeds) => void
  /** Withdraws previously recorded grades when a review becomes unrated or loses eligibility (for example after CI revocation). */
  withdrawGrade?: (target: ChangeTarget, head: string, base: string) => void
  /** Whether an agent works on a change again, as Hobkin's items say: its waiting review is dropped, and its row says why. */
  backAtWork?: (target: ChangeTarget) => boolean
  /** When a change at a commit finished, as an ISO time, or null while that is not known: the line's clock for it. */
  finishedAt?: (target: ChangeTarget, head: string | null) => string | null
  /**
   * Carries a change's newest review to the commit it moved to when the review still holds there (spec 058, A5),
   * instead of building it again. A host given none builds it again, as before.
   */
  carry?: (target: ChangeTarget, head: string) => Promise<Carried>
  /** Whether Hobkin closed a change without a merge, or no longer has it (spec 058): its review leaves the list. */
  closed?: (target: ChangeTarget) => boolean
  /**
   * Queues confirmed `approve-merge` verdicts in the background per repository and automatically spawns a durable
   * agent to resolve conflicts, run checks, and finish the merge when conflicts or stale-base blockers arise.
   */
  backgroundMerge?: BackgroundMergeSeat & {
    folderOf?: (target: ReviewTarget, head: string) => Promise<string | null>
  }
}

/**
 * The reviews' own agents (086-review-rework), as the discuss commands keep them: which Hobkin is a review's agent and
 * whether it has ended, and the way to end it.
 */
export interface ReviewAgents {
  /** The review's agent as its status says it, or null while it has none. */
  of(id: string): NonNullable<ReviewStatus['agent']> | null
  /** Ends the review's agent when it is there. Its conversation stays. */
  end(id: string): Promise<unknown>
}

/** A pull request, as a review target. */
type PullTarget = Extract<ReviewTarget, { kind: 'pull' }>

/** A finished Hobkin change, as a review target. */
type ChangeTarget = Extract<ReviewTarget, { kind: 'change' }>

interface Job {
  automatic: boolean
  target: ReviewTarget
  head: string | null
  refresh: boolean
  /**
   * Whether its change review starts once its graph is drawn. False when only the graph and its files were asked for, as
   * the window's code look asks (spec 071); an ask for the change review while the job waits or runs sets it.
   */
  changeReview: boolean
}

/** A finished change's pull request: where it goes, and what it says. */
interface Publication {
  plan: PublishPlan
  pull: { head: string; title: string; body: string }
}

/** How a pull request is merged, as its repository allows: squashed, with a merge commit, or rebased. */
type MergeMethod = 'squash' | 'merge' | 'rebase'

/** What approve and merge does to a pull request: the review it posts first, if any, and how it merges. */
/** How a named code host lands and closes the user's pull requests, its own way (spec 048, entry 26). */
export interface HostWays {
  /** Whether Hobkin may merge there. */
  merge: boolean
  /** The comment that asks the host to merge, and what it does once that is posted. Null when the file names none. */
  mergeBy: { comment: string; after?: string } | null
  /** The user's email addresses: on such a host the user opened a pull request when one is its author's name. */
  emails: readonly string[]
  /** Deletes a branch there with git, only while it is at `sha`. */
  deleteBranch: (branch: string, sha: string) => Promise<void>
}

interface Merge {
  /** On a named host, the comment that asks it to merge, which is posted in place of a merge. */
  asks?: { comment: string; after?: string }
  post: PullReviewPost | null
  method: MergeMethod
  base: string
  /** The user opened it: GitHub lets nobody approve their own pull request. */
  mine: boolean
  /** The commit it merges: where the pull request is now, as the preview showed it. */
  head: string
  /** Head branch ref reported by the code host, used when an unreviewed pull request needs conflict recovery. */
  branch?: string
  /** Conflict or stale-base reason detected at preview time when background conflict recovery is enabled. */
  needsFix?: string
}

interface VerdictSelection {
  keepEditsOn?: string
  suggestionIds?: readonly string[]
}

/** A verdict's preview, with the review, card and pull request it was built from. */
interface Planned {
  preview: VerdictPreview
  review: Review | null
  /** Null for a pull request from GitHub. */
  card: ChangeCard | null
  /** For `approve` on a finished change. */
  publication?: Publication
  /** For `approve-merge` on a pull request. */
  merge?: Merge
  /** For `approve-merge` on a finished change, with git's word on how it lands. */
  plan?: MergePlan
  /** Snapshot of the feedback that will get a receipt, never a later editor's revision. */
  feedback?: { notes: readonly Note[]; suggestions: readonly ReviewSuggestion[]; revision?: string | null; baseBranch?: string | null }
  /** Nothing is left to do: it merged already. */
  done?: string
  /** For `discard` and `discard-branch`. */
  discard?: Discard
}

/** A pull request on GitHub, by where it lives. */
interface PullPlace {
  owner: string
  repo: string
  number: number
  /** The named code host it lives on, or none for GitHub. */
  host?: string
}

/** What a discard closes on GitHub, and under what name it says so: the pull request under review, or a finished change's own. */
interface Discard {
  /** Null for a finished change with no pull request open: nothing goes to GitHub then. */
  pull: (PullPlace & { named: string }) | null
  /** The reviewer's words, posted on the pull request before it is closed. Null when there are none. */
  comment: string | null
  /** For `discard-branch` on a pull request: its head branch, deleted on GitHub once it is closed, only while it is still at `sha`. */
  branch?: PullBranch
  /** For `discard-branch` on a finished change: what Hobkin said deleting its branch takes, which it deletes once it took the no. */
  deletes?: BranchPlan
  /** For a finished change: whether Hobkin takes the no. False once Hobkin is done with it, when it only leaves the list. */
  declines?: boolean
}

/** A pull request's head branch as GitHub had it when it was shown: its name, its commit, and its repository's node id. */
interface PullBranch {
  ref: string
  sha: string
  /** GitHub's id of the repository, which its delete needs. None on a named host, which deletes with git. */
  repo?: string
}

/**
 * GitHub's one delete of a branch that is pinned to a commit: `updateRefs` moves the ref from `beforeOid` to nothing,
 * atomically, and changes nothing when the ref is anywhere else (docs.github.com/en/graphql/reference/git). `force` only
 * lets it move other than forward; the commit it must be at still holds.
 */
const DELETE_REF =
  'mutation($repo: ID!, $name: GitRefname!, $before: GitObjectID!) { updateRefs(input: { repositoryId: $repo, refUpdates: [{ name: $name, beforeOid: $before, afterOid: "0000000000000000000000000000000000000000", force: true }] }) { clientMutationId } }'

/**
 * What deleting a finished change's own branch takes, as Hobkin reads it (`deleteBranch` with `look`): the branch, where it
 * is on this Mac and on origin, the worktree that goes with it and what git ignores in that worktree, and how many commits
 * no other branch or tag on this Mac holds, or null when git cannot say. Hobkin deletes it only when told exactly this again.
 */
interface BranchPlan {
  branch: string
  here: string | null
  remote: { name: string; url: string; sha: string } | null
  worktree: string | null
  /** The files and folders git ignores in the worktree, such as `.env` or `build/`. An older Hobkin says nothing of them. */
  ignored?: string[]
  lost: number | null
  /** The other unfinished items that work on the branch too, which Hobkin drops with it. None when it names none. */
  sharing?: { id: string; title: string }[]
}

/** A folder as the user knows it, with their home folder as `~`. */
function tilde(path: string): string {
  const home = homedir()
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** Where a remote is, in words: a repository on GitHub by its name, any other by its address. */
function remoteWords({ name, url }: { name: string; url: string }): string {
  const repo = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(url)?.[1]
  return repo ? `on GitHub, in ${repo}` : `on ${name}, at ${url}`
}

/**
 * What deleting a finished change's branch takes, line by line: where the branch goes, its worktree and the files git
 * ignores in it (three by name, then how many more), and the commits no other branch or tag on this Mac holds.
 */
function deletionLines({ branch, here, remote, worktree, ignored = [], lost, sharing = [] }: BranchPlan): string[] {
  const there = remote ? remoteWords(remote) : null
  const where = here ? (there ? `on this Mac and ${there}` : 'on this Mac') : `${there ?? 'on origin'}. It is gone from this Mac already`
  const losing =
    lost == null
      ? 'Commits on no other branch or tag on this Mac are lost.'
      : lost === 0
        ? 'No commit is lost: every one on it is on another branch or tag on this Mac.'
        : `${count(lost, 'commit')} on no other branch or tag on this Mac ${lost === 1 ? 'is' : 'are'} lost.`
  return [
    `Then delete its branch ${branch} ${where}.`,
    ...(worktree ? [`Remove the worktree that holds it, at ${tilde(worktree)}.`] : []),
    ...(worktree && ignored.length > 0 ? [`Files git ignores in its worktree go with it: ${some(ignored)}.`] : []),
    ...(sharing.length > 0 ? [`Drop ${some(sharing.map(({ title }) => title))} too, which ${sharing.length === 1 ? 'works' : 'work'} on that branch.`] : []),
    losing,
  ]
}

/** The pull request a github.com address names, or null for any other address. */
function pullOfAddress(address: string): PullPlace | null {
  const found = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)\/?$/.exec(address)
  return found ? { owner: found[1]!, repo: found[2]!, number: Number(found[3]) } : null
}

/** What a preparation did, for the log its change review takes over, and what it reviews once it is read. */
interface RunLog {
  head: string | null
  startedAt: string
  lines: AssessmentLogLine[]
  request?: AssessmentRequest
  /** Why it stopped, when it did. */
  error?: string
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Who wrote a pull request, as its host names them, and the description they gave it. */
interface PullAuthorship {
  author: string | null
  description: string
}

/** A pull request's author and description, as its host says now. */
async function pullAuthorship(target: PullTarget, api: HostApi): Promise<PullAuthorship> {
  const path = `repos/${target.owner}/${target.repo}/pulls/${target.number}`
  try {
    const pull = JSON.parse(await api({ path })) as { user?: { login?: string }; body?: string | null }
    return {
      author: pull.user?.login ?? null,
      description: (pull.body ?? '').replace(/\r\n?/g, '\n').trim(),
    }
  } catch (error) {
    throw new Unavailable(messageOf(error))
  }
}

/** What a review is about when neither a run nor Hobkin nor the home can say: the target's own names. */
const aboutFromTarget = (target: ReviewTarget) =>
  target.kind === 'change' ? { title: target.item, project: target.slug } : { title: `#${target.number}`, project: `${target.owner}/${target.repo}` }

/** What a change review reviews, as its status says it: the project, the title, both commits and the size. */
function requestOf(target: ReviewTarget, review: Review): AssessmentRequest {
  const { change } = review
  return {
    kind: target.kind,
    project: change.project,
    ...(target.kind === 'pull' ? { number: target.number } : {}),
    title: change.title,
    base: change.base,
    head: change.head,
    files: change.files,
    added: change.additions,
    removed: change.deletions,
  }
}

/** A few names, quoted: `"a", "b" and 3 more`. */
function some(names: readonly string[], shown = 3): string {
  const quoted = names.slice(0, shown).map((name) => `"${name}"`)
  if (names.length > shown) return `${quoted.join(', ')} and ${names.length - shown} more`
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}` : (quoted[0] ?? '')
}

/** A preview may describe a blocker but can never retarget the user's approval to another commit. */
function requireReviewedHead(name: string, at: string, current: string | null) {
  if (!current) throw new Unavailable(`The live commit of ${name} could not be verified. Refresh the review before trying again.`)
  if (current !== at) throw new Unavailable(`Nothing was merged: ${name} moved to ${current.slice(0, 7)} after its review at ${at.slice(0, 7)}. Look at the review again.`)
}

/**
 * Which commit a verdict's review was built at: this one, or, for a review carried here, the one it was built from,
 * with this one where its tests ran (spec 058).
 */
export function reviewedAt(at: string, carried?: { from: string; why: string }): string {
  const here = at.slice(0, 7)
  if (!carried) return `At commit ${here}, the one this review was built from.`
  const from = carried.from.slice(0, 7)
  return `Carried from ${from} to ${here}, its tests run at ${here}: this review was built from ${from}.`
}

function landingLines(plan: MergePlan, pr: string | null, carried?: { from: string; why: string }, background = false): string[] {
  const at = plan.head.slice(0, 7)
  const how =
    plan.route === 'refreshMerge' || plan.merges === 'conflicts'
      ? `It conflicts with ${plan.into}. Queue in the background: spawn an agent to resolve conflicts, run checks, and merge into ${plan.into}.`
      : plan.route === 'mergePr'
        ? `Merge its pull request on GitHub${pr ? `, ${pr}` : ''}, at ${at}.`
        : plan.merges === 'fast-forward'
          ? `Merge it into ${plan.into} on this machine: ${plan.into} moves up to ${at}. Nothing is pushed.`
          : `Merge it into ${plan.into} on this machine, with a merge commit. Nothing is pushed.`
  const keep = plan.keepEdits ? [`Local edits overlap this merge. Switch this checkout to the new branch ${plan.keepEdits.branch} first. It stays there with all edits and staging intact. Nothing from your edits goes into ${plan.into}.`] : []
  const queueNote = background && plan.route !== 'refreshMerge' && plan.merges !== 'conflicts' ? ['Runs in the background merge queue and spawns a conflict-fix agent if needed.'] : []
  return [...keep, how, ...queueNote, reviewedAt(plan.head, carried)]
}

/** Why a review's change review stops, or never starts, once its change is done on its host. */
const closedWords = (target: ReviewTarget) =>
  target.kind === 'change' ? 'Its change merged, so its review is not needed.' : 'Its pull request is closed, so its review is not needed.'

/** A merged change, in the words a verdict on it answers with. */
const mergedWords = (landing: ReviewLanding) => `Already merged${landing.into ? ` into ${landing.into}` : ''}${landing.sha ? ` at ${landing.sha.slice(0, 7)}` : ''}.`

/** The words for how a pull request is merged, in a preview. */
const MERGE_WORDS: Record<MergeMethod, string> = {
  squash: 'by squashing its commits into one',
  merge: 'with a merge commit',
  rebase: 'by rebasing its commits onto it',
}

/** How often a review asks where its change is now: when it is opened, and for each finished change the background watches. */
export const LOOK_AGAIN_MS = 60_000
const PULL_QUIET_MS = 10 * 60_000

/** A version of something the background prepares, which it looks at once: its commit, and when it last changed on its host. */
const versionOf = (head: string | null, updatedAt: string | null = null) => `${head ?? ''}@${updatedAt ?? ''}`
/** A whole commit id, SHA-1 or SHA-256: what an exact verdict is held to, never a prefix. */
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/**
 * The rules the host draws a graph by. A review asked for whose graph was drawn by older rules is drawn again: 2 is the
 * graph whose nodes say what they are and whose tests, dependencies and pull request life cycles are wired; 3 draws
 * the request's life cycle out to its entry points and routes; 4 requires observed verification before marking spec
 * criteria proven.
 */
export const GRAPH_RULES = 4

/** Every review the host has prepared or is preparing, and what to do with them. */
/**
 * What a preview says of where the comments went: how many moved onto the lines they are about, and how many of those
 * Hobkin placed and worded; and how many are about code the host does not show, which go in the review's words.
 */
function placementWords(where: string, comments: number, placed: readonly PlacedComment[]): string[] {
  const moved = placed.filter((each) => each.by != null).length
  const worded = placed.filter((each) => each.by === 'agent').length
  const left = comments - placed.length
  const said: string[] = []
  if (moved) {
    const which = moved === 1 ? 'One comment' : `${moved} comments`
    const goes = moved === 1 ? 'goes on the line it is about' : 'go on the lines they are about'
    const byHobkin = !worded ? '' : worded === moved ? ', placed and worded by Hobkin' : `, ${worded} of them placed and worded by Hobkin`
    said.push(`${which} not on a line ${where} shows ${goes}${byHobkin}.`)
  }
  if (left) {
    const which = left === 1 ? 'One comment is' : `${left} comments are`
    said.push(`${which} about code ${where} does not show in this pull request, so ${left === 1 ? 'it goes' : 'they go'} in the review's words.`)
  }
  return said
}

export class Reviews {
  private readonly listeners = new Set<() => void>()
  private readonly removing = new Set<string>()

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  notify(): void {
    this.options.onChange?.()
    for (const listener of this.listeners) {
      try { listener() } catch (error) { this.options.log?.(`Review listener failed: ${error}`) }
    }
  }

  /** The reviews' own agents, once the host gives them: until then a status says none, and a verdict ends none. */
  private agents: ReviewAgents | null = null

  /** Gives the reviews their own agents (086-review-rework): each status says its review's, and a verdict or a removal ends it. */
  useAgents(agents: ReviewAgents): void {
    this.agents = agents
  }

  /** A verdict or a removal ends the review for now, and its agent with it. An agent that could not be ended undoes nothing. */
  private endAgent(id: string): void {
    const agents = this.agents
    if (!agents) return
    void Promise.resolve()
      .then(() => agents.end(id))
      .catch((error: unknown) => this.options.log?.(`Review ${id}: its agent could not be ended: ${messageOf(error)}`))
  }

  private readonly statuses = new Map<string, ReviewStatus>()
  private readonly queue: Job[] = []
  private readonly running = new Map<string, Promise<void>>()
  /** The job each preparation under way runs, so an ask for its change review that comes meanwhile still has one start. */
  private readonly jobsUnderWay = new Map<string, Job>()
  private readonly opened = new Map<string, Prepared>()
  /** The version of each watched review last looked at, so the background looks at each version once. */
  private readonly watched = new Map<string, string>()
  private readonly observations = new Map<string, PullObservation>()
  private readonly wakes = new Map<string, ReturnType<typeof setTimeout>>()
  private latestWatch: readonly Watched[] = []
  private watchLimit = 3
  private retryWhenFree = false
  /** The finished changes the background was last handed: those Hobkin lists on Work. */
  private finished = new Set<string>()
  /** Each repository's line, worked out again each time the background is handed the finished changes (spec 058). */
  private line: Line = { current: new Set(), waits: new Map() }
  /** The reviews the user asked for since this host started: the line never drops what waits for one. */
  private readonly userAsked = new Set<string>()
  /** The pull requests the background was last handed to review by themselves, as the user's setting names them. */
  private watchedPulls = new Set<string>()
  /** The reviews being carried to their change's new commit now. */
  private readonly carrying = new Set<string>()
  /** When Review again was last asked with nothing changed, by review: a second press soon after builds it. */
  private readonly againAt = new Map<string, number>()
  /** When each review was last opened or had a file read, by this host's clock, and when that was last kept in the home. */
  private readonly readAt = new Map<string, number>()
  private readonly readKept = new Map<string, number>()
  private readonly controller = new AbortController()
  private working = false
  /** When each review last asked where its change is now (background or interactive), and last interactive open check. */
  private readonly lookedAt = new Map<string, number>()
  private readonly lookedInteractiveAt = new Map<string, number>()
  private readonly looking = new Map<string, { reason: 'interactive' | 'background'; promise: Promise<void> }>()
  /** What each change's card named when this host last looked its commit up. The look stands until the card names another. */
  private readonly cardAtLook = new Map<string, string | null>()
  /** The commit each review's change was last looked up at, for one this host has no status of: a look makes no status. */
  private readonly lookedHead = new Map<string, string>()
  /** The watched pull requests GitHub's list named no commit for, as an older list does: their rows say so. */
  private pullsWithoutHead = new Set<string>()
  /** The watched pull requests GitHub's list gave no time for but their last update: their wait counts from that. */
  private pullsWithoutTimes = new Set<string>()
  /** The last failed build of each target, as the home keeps it, read once. */
  private readonly failures = new Map<string, BuildFailed | null>()
  /** Where each change started when this host last looked, and the commit it was at then: a start holds for that commit alone. */
  private readonly lookedStart = new Map<string, { head: string; start: string; stale: boolean; empty?: boolean; historical?: ReviewStatus['historical'] }>()
  /** Who wrote each pull request a finished change opened, by the pull request's review name, once its host has been asked. */
  private readonly openedPullAuthorship = new Map<string, Promise<PullAuthorship>>()
  /** How many notes Hobkin has written, so two in the same millisecond still have their own ids. */
  private written = 0
  /** The reviews someone asked for, by the window or by Hobkin, as against what the background prepares by itself. */
  private sweeping = false
  private sweptAt = Number.NEGATIVE_INFINITY
  private readonly asked = new Set<string>()
  /** Reviews the user stopped while their map was being prepared: the change review after it does not start. */
  private readonly halted = new Set<string>()
  /** When each review's status last changed, in milliseconds by the host's clock. */
  private readonly changedAt = new Map<string, number>()
  /** What each review is about, as its change read when it was prepared. */
  private readonly about = new Map<string, { title: string; project: string }>()
  /** Last advisory CI status, and one active read per candidate. */
  private readonly ciStatuses = new Map<string, ReviewCi>()
  private readonly ciReads = new Map<string, { head: string; request: object }>()
  /** Per-review CI check timing/backoff so terminal CI stops polling and pending CI backs off. */
  private readonly ciChecked = new Map<string, { head: string; state: ReviewCi['state']; at: number; attempts: number }>()
  /** Per-review hosted-checks backoff while assessments wait for pending CI. */
  private readonly checksChecked = new Map<string, { head: string; at: number; attempts: number }>()
  /** Latest non-sample batched open PR snapshot from the GitHub integration, keyed by review id (`pr:owner/repo/n`). */
  private readonly knownPulls = new Map<string, PullRequest>()
  private hasKnownPulls = false
  /** Tracks idle (`reviewHead === null`) reviews already checked once for `(head, pr)` so background watches never re-poll them every minute. */
  private readonly idleChecked = new Map<string, { head: string | null; pr: string | null }>()
  /** Each pull request's merge, as its code host last said it when its review opened, looked again or was built again. */
  private readonly merges = new Map<string, PullMerge>()
  /** The read of each pull request's merge under way, and the one more read waiting after a code host still working it out. */
  private readonly mergeReads = new Map<string, Promise<void>>()
  private readonly mergeAgain = new Map<string, ReturnType<typeof setTimeout>>()
  /** What each review's latest preparation did. */
  private readonly runs = new Map<string, RunLog>()
  /** The verdict under way on each review, and the token it was confirmed with: one at a time. */
  private readonly mergePreviews = new Map<string, { confirm: string; head: string; keepEditsOn?: string; unreviewed: boolean }>()
  private viewerLogin: string | null = null
  private viewerLookedAt: number | null = null
  private viewerRead: Promise<void> | null = null
  private readonly deciding = new Map<string, { identity: string; done: Promise<{ message: string }> }>()
  /** The confirmations whose words went on a pull request: one confirmation posts once, so the same words never go twice. */
  private readonly posted = new Set<string>()
  /** The grammar check of each set of words, so a confirmation and its yes post the same words, checked once. */
  private readonly grammared = new Map<string, Promise<GrammarResult>>()
  /** What each pull request's code host shows in its diff at a commit: the lines it takes comments on. */
  private readonly shownDiffs = new Map<string, Promise<Commentable | null>>()
  /** Where the placing agent put each set of comments at a commit, so a confirmation and its yes post the same. */
  private readonly placings = new Map<string, Promise<Map<string, { place: PlacedComment['place']; body: string }>>>()
  /** What Hobkin is doing about a risky answer on each change, while it asks Hobkin: one at a time for a change. */
  private readonly settling = new Map<string, Promise<'done' | 'later'>>()
  /** The commit each finished change was last looked at for a risky answer, and when: done looks are not repeated, others after a minute. */
  private readonly riskLooked = new Map<string, { head: string; at: number }>()
  private readonly mergeQueue: BackgroundMergeQueue | null
  private readonly options: ReviewsOptions

  constructor(options: ReviewsOptions) {
    this.options = options
    this.mergeQueue = options.backgroundMerge ? new BackgroundMergeQueue(options.backgroundMerge) : null
  }

  /** Waits for one queued background merge (or all of them when omitted) to settle. */
  async settledMerges(id?: string): Promise<void> {
    await this.mergeQueue?.settled(id ? reviewIdOf(this.target(id)) : undefined)
  }

  private now() {
    return (this.options.now ?? Date.now)()
  }

  /** `at` is when it changed, for a caller that has read the clock already. */
  private set(id: string, change: Partial<ReviewStatus>, at = this.now()) {
    const next = { ...this.stored(id), ...change }
    // A start is only said while something is queued or under way.
    if (next.phase == null) delete next.startedAt
    this.statuses.set(id, next)
    this.changedAt.set(id, at)
    this.notify()
  }

  /** Adds a line to what the review's preparation did, keeping the latest. */
  private say(id: string, text: string) {
    const run = this.runs.get(id)
    if (!run) return
    run.lines.push({ at: new Date(this.now()).toISOString(), text })
    if (run.lines.length > LOG_LINES) run.lines.splice(0, run.lines.length - LOG_LINES)
  }

  private target(id: string): ReviewTarget {
    const target = targetOfReviewId(id)
    if (!target) throw new Error(`There is no review named ${id}.`)
    return target
  }

  /** What this host knows of a review's preparation, before asking where its change is now. */
  private stored(id: string): ReviewStatus {
    const known = this.statuses.get(id)
    if (known) return known
    // A review prepared before the host started is ready from its file.
    const newest = this.options.store.newest(this.target(id))
    if (!newest) return IDLE_STATUS(id)
    return { ...IDLE_STATUS(id), state: 'ready', preparedAt: newest.meta?.preparedAt ?? new Date(newest.at).toISOString(), storyBy: newest.meta?.storyBy ?? null, ...(newest.meta?.owner ? { owner: newest.meta.owner } : {}), ...(newest.meta?.code ? { code: newest.meta.code } : {}) }
  }

  /** A preparation of this review is waiting or under way. */
  private preparing(id: string): boolean {
    return this.removing.has(id) || this.running.has(id) || this.queue.some((job) => reviewIdOf(job.target) === id)
  }

  /** A preparation of this review is waiting or under way that starts its change review once its graph is drawn. */
  private preparingReview(id: string): boolean {
    if (this.jobsUnderWay.get(id)?.changeReview) return true
    return this.queue.some((job) => reviewIdOf(job.target) === id && job.changeReview)
  }

  /**
   * How a review's change review stands at `head`: as it runs or ran; queued behind the graph it starts from while that
   * is prepared, with what the preparation did so far; or failed, with why, when the preparation could not finish. A
   * graph built alone has none behind it. Undefined on a host with no change reviews.
   */
  private assessmentOf(id: string, target: ReviewTarget, head: string | null): AssessmentStatus | undefined {
    const { assessments } = this.options
    if (!assessments) return undefined
    if (!this.decisionRange(target, head)) return { state: 'idle', head }
    const known = this.withFix(target, assessments.status(target, head, this.startFor(id, head)?.start))
    const run = this.runs.get(id)
    if (!run || known.state === 'queued' || known.state === 'running' || (head && run.head && run.head !== head)) return known
    const preparing = this.preparingReview(id)
    if (!preparing && !(run.error && (known.state === 'idle' || known.state === 'failed'))) return known
    const shared = { head: run.head ?? head, startedAt: run.startedAt, ...(run.request ? { request: run.request } : {}), log: [...run.lines] }
    if (!preparing) return { state: 'failed', ...shared, error: run.error }
    return { state: 'queued', ...shared, percent: 0, eta: null, now: run.lines.at(-1)?.text ?? 'Waiting for its turn.', steps: pendingSteps() }
  }

  /** Where Hobkin's own work on a finished change stands, or null for a pull request, a host that cannot say, or a read that failed. */
  private ownWorkOf(target: ReviewTarget): RiskWork | null {
    if (target.kind !== 'change' || !this.options.ownWork) return null
    try {
      return this.options.ownWork(target)
    } catch (error) {
      this.options.log?.(`Review ${reviewIdOf(target)} could not read Hobkin's work on it: ${messageOf(error)}`)
      return null
    }
  }

  /** A ready answer of risky to deploy on Hobkin's own change, with what Hobkin does about it (A39). Anything else as it is. */
  private withFix(target: ReviewTarget, known: AssessmentStatus): AssessmentStatus {
    if (known.state !== 'ready' || !known.summary || !known.head || deployOf(known.summary) !== 'risky') return known
    const work = this.ownWorkOf(target)
    const fix = work && riskShown(this.options.store.riskFix(target), known.head, work)
    return fix ? { ...known, fix } : known
  }

  /**
   * Sends Hobkin's agent back to its own finished change whose AI review at the commit its card is at says risky to
   * deploy, with what the review found, or leaves the change to the user once Hobkin has done what it may (A37, A38).
   * A pull request is never sent back. Called when a review finishes, and by the background as the host publishes its
   * state, so a restart, a Hobkin that was not open and work mode running again each send what waited. One at a time
   * for a change. Never throws: what Hobkin refuses is logged, and tried again later.
   */
  async settleRisk(id: string): Promise<void> {
    await this.riskTurn(id)
  }

  /** Waits for every look at a risky answer under way. For tests and for closing. */
  async settledRisk(): Promise<void> {
    while (this.settling.size) await Promise.all([...this.settling.values()])
  }

  /** One look at a change's risky answer: `done` when nothing is left to try at this commit, `later` when something should be tried again. */
  private riskTurn(id: string): Promise<'done' | 'later'> {
    const under = this.settling.get(id)
    if (under) return under
    const turn = this.riskLook(id).finally(() => this.settling.delete(id))
    this.settling.set(id, turn)
    return turn
  }

  private async riskLook(id: string): Promise<'done' | 'later'> {
    const target = targetOfReviewId(id)
    const { assessments, store } = this.options
    if (target?.kind !== 'change' || !assessments || !this.options.ownWork) return 'done'
    if (this.closedOn(target) || this.landingOf(target)) return 'done'

    const work = this.ownWorkOf(target)
    const head = work?.head
    if (!work || !head || !this.currentPullHead(target, head)) return 'later'
    if (!this.decisionRange(target, head)) return 'later'
    const known = assessments.status(target, head, this.startFor(id, head)?.start)
    if (known.state !== 'ready' || !known.summary || deployOf(known.summary) !== 'risky') return 'done'

    const record = store.riskFix(target)
    const step = riskStep(record, head, work)
    // Work mode starts nothing on its project now: what would go, goes once it runs.
    if (!step) return work.held ? 'later' : 'done'

    const base = this.startFor(id, head)?.start
    if (this.options.sources.change.start && !await this.currentAssessment(target, head, base)) return 'later'
    const findings = fixBrief(assessments.read(target, head, base)?.units ?? { units: [] }) ?? deployWhy(known.summary)
    const at = new Date(this.now()).toISOString()
    try {
      if (step.do === 'send') {
        await this.options.work().workAction('fixRisk', target.slug, target.item, { head, findings })
        store.saveRiskFix(target, { ...store.riskFix(target), rounds: [...record.rounds, { head, at }] })
      } else {
        const asked = { head, rounds: record.rounds.length, why: step.why, findings }
        const answer = (await this.options.work().workAction('riskStays', target.slug, target.item, asked)) as { action?: unknown } | null
        const action = typeof answer?.action === 'string' ? answer.action : null
        store.saveRiskFix(target, { ...store.riskFix(target), waiting: { head, at, why: step.why, action } })
      }
    } catch (error) {
      this.options.log?.(`Review ${id}: Hobkin did not ${step.do === 'send' ? 'send an agent back to make it safe' : 'leave it to you'}: ${messageOf(error)}`)
      return 'later'
    }
    this.notify()
    return 'done'
  }

  /**
   * The background's look at the risky answers of the finished changes on Work: each change once for each commit its
   * card is at, and again a minute later while something stopped it, as Hobkin not being open or work mode starting
   * nothing. A change that leaves Work, as when an agent goes back to it, is looked at afresh when it comes back.
   */
  private watchRisk(wanted: readonly Watched[]) {
    if (!this.options.ownWork || !this.options.assessments) return
    const now = this.now()
    const shown = new Set(wanted.map(({ id }) => id))
    for (const id of this.riskLooked.keys()) if (!shown.has(id)) this.riskLooked.delete(id)
    for (const { id, head } of wanted) {
      if (!head || !id.startsWith('change:')) continue
      const looked = this.riskLooked.get(id)
      if (looked?.head === head && now - looked.at < LOOK_AGAIN_MS) continue
      this.riskLooked.set(id, { head, at: now })
      void this.riskTurn(id).then((done) => {
        if (done === 'done' && this.riskLooked.get(id)?.head === head) this.riskLooked.set(id, { head, at: Number.POSITIVE_INFINITY })
      })
    }
  }

  /** A finished review can arrive after its branch was integrated; cached status alone cannot authorize a notice or retry. */
  async currentAssessment(target: ReviewTarget, head: string, base?: string): Promise<boolean> {
    if (!this.currentPullHead(target, head) || this.closedOn(target) || this.landingOf(target)) return false
    if (target.kind !== 'change') return true
    const id = reviewIdOf(target)
    const source = this.options.sources.change
    try {
      if (!base || await source.head(target) !== head) return false
      const start = await source.start?.(target, head)
      if (!start) return false
      await this.keepStart(id, head, start)
      return start === base && this.decisionRange(target, head) && this.status(id).head === head && !this.isClosed(target) && !this.isBackAtWork(target)
    } catch {
      this.lookedStart.delete(id)
      return false
    }
  }

  /** The user gave a verdict on this commit of Hobkin's own change: Hobkin sends no agent back to it by itself (A37). */
  private answered(target: ReviewTarget, head: string) {
    if (target.kind !== 'change') return
    const record = this.options.store.riskFix(target)
    if (!record.answered.includes(head)) this.options.store.saveRiskFix(target, { ...record, answered: [...record.answered, head] })
  }

  /**
   * How a review's preparation stands. A ready review is outdated when its change is at a commit no review was built
   * for: it still opens, and says so, until a newer one is ready.
   */
  /**
   * How a review stands. A pull request's also says its merge as its code host last said it (`merge`), which the window
   * reads until the shared status carries it.
   */
  status(id: string): ReviewStatus & { merge?: PullMerge } {
    const target = this.target(id)
    const known = this.stored(id)
    // A finished change's card names its commit, and can be a commit behind after an agent reworked the change. What
    // this host looked up, in git or on the code host, stands until the card names another commit than it did then.
    const head = this.headOf(id, this.options.head?.(target) ?? null)
    const at = head ?? this.opened.get(id)?.review.change.head ?? null
    const assessment = this.assessmentOf(id, target, at)
    const landing = this.landingOf(target)
    const start = this.startFor(id, head)
    const stale = known.state === 'ready' && head != null && (!this.options.store.has(target, head) || start?.stale === true)
    const mergeAsked = this.mergeAskedOf(target, landing)
    const pr = target.kind === 'change' ? this.pullOfChange(target)?.pr : undefined
    const card = target.kind === 'change' ? this.options.card(target.slug, target.item) : null
    const comparison = this.comparisonOf(target, head)
    const current = this.decisionRange(target, head)
    const scores = current ? card?.scores : null
    // What its code host says now of a conflict outweighs what it said when the review read the pull request.
    const ci = this.ciStatuses.get(id)
    const checked = this.merges.get(id)
    const merge = target.kind === 'pull' || checked?.head === head ? checked : undefined
    const was = card?.code ?? known.code
    const conflict = merge?.state === 'conflicts' ? true : merge?.state && merge.state !== 'unknown' ? false : (was?.conflict ?? null)
    const code = merge?.state ? { behind: was?.behind ?? null, conflict, base: merge.base ?? was?.base ?? null } : was
    const startsAt = start?.start
    // A change not built at its commit says why it waits, and how many are ahead of it.
    const turn = comparison !== 'integrated' && comparison !== 'empty' && !known.phase && (stale || head == null || !this.options.store.has(target, head)) ? this.turnOf(id, target, head) : undefined
    const carriedFrom = assessment?.state === 'ready' ? assessment.summary?.carried : undefined
    // The ratings of the review that opens: of the commit it was built for, which they name, when the change moved on.
    const needs = !current ? [] : this.needsOf(target, !comparison && stale ? (this.opened.get(id)?.review.change.head ?? at) : at, head, carriedFrom)
    const rating = this.ratingFor(target, head, assessment, turn, needs)
    const presentationRevision = this.options.assessments?.presentationRevision?.(target)
    const owner = target.kind === 'pull' && !target.host && known.owner && this.viewerLookedAt != null
      ? resolveGitHubPullOwner(known.owner, this.viewerLogin) ?? undefined
      : known.owner
    return {
      ...known,
      ...(owner ? { owner } : {}),
      ...(presentationRevision ? { presentationRevision } : {}),
      head,
      stale,
      ...(comparison ? { comparison } : {}),
      ...(comparison && start?.historical ? { historical: start.historical } : {}),
      ...(turn ? { turn } : {}),
      rating,
      ...(needs.length ? { needs } : {}),
      ...(carriedFrom ? { carried: { from: carriedFrom.from, why: carriedFrom.why } } : {}),
      ...(assessment ? { assessment } : {}),
      ...(landing ? { landing } : {}),
      ...(mergeAsked ? { mergeAsked } : {}),
      ...(pr ? { pr } : {}),
      ...(scores ? { scores } : {}),
      ...(code ? { code } : {}),
      ...(startsAt ? { startsAt } : {}),
      ...(merge ? { merge } : {}),
      ...(ci ? { ci: ci.head === head ? ci : { ...unavailableCi(ci.head), state: 'stale' as const } } : {}),
      ...(this.agents ? { agent: this.agents.of(id) } : {}),
    }
  }

  private startFor(id: string, head: string | null) {
    const known = this.lookedStart.get(id)
    return known?.head === head ? known : undefined
  }

  private comparisonOf(target: ReviewTarget, head: string | null): ReviewStatus['comparison'] {
    if (target.kind !== 'change' || !this.options.sources.change.start) return undefined
    const range = this.startFor(reviewIdOf(target), head)
    if (!range) return 'unknown'
    if (range.start === head) return 'integrated'
    return range.empty ? 'empty' : 'pending'
  }

  /** Only a graph for the current comparison can contribute a decision. */
  private decisionRange(target: ReviewTarget, head: string | null): boolean {
    const comparison = this.comparisonOf(target, head)
    return !comparison || (comparison === 'pending' && !this.startFor(reviewIdOf(target), head)?.stale)
  }

  /** The commit a review's change is at: what this host last looked up, until `card` names another commit than it did then. */
  private headOf(id: string, card: string | null): string | null {
    const looked = this.statuses.get(id)?.head ?? this.lookedHead.get(id) ?? null
    if (looked == null) return card
    const cardAsAtLook = card === (this.cardAtLook.get(id) ?? null)
    return cardAsAtLook ? looked : (card ?? looked)
  }

  /** Whether a change's AI review at this commit is due: it never started there, or a quit or a crash cut it short. */
  private assessmentDue(target: ReviewTarget, head: string): boolean {
    const { assessments } = this.options
    if (!assessments) return false
    return assessments.status(target, head, this.startFor(reviewIdOf(target), head)?.start).state === 'idle' || assessments.cutShort(target, head)
  }

  /**
   * Whether the background will start this finished change's review when its turn comes: Hobkin lists it as finished,
   * nothing is under way for it, the background has not looked at it at this commit yet, and nothing ran there, or what
   * ran was cut short. A review the user stopped or removed at this commit is looked at already, so it does not wait.
   */
  private waitsItsTurn(id: string, target: ReviewTarget, status: ReviewStatus): boolean {
    // A finished change, or a pull request the workload names: what the background reviews when its turn comes.
    if (target.kind === 'change' ? !this.finished.has(id) : !this.watchedPulls.has(id)) return false
    if (this.preparing(id) || status.phase || status.landing || status.mergeAsked?.state === 'merging' || status.comparison === 'integrated' || status.comparison === 'empty') return false
    const { head } = status
    if (this.failedBuild(target, head)) return true
    if (this.watched.get(id) === versionOf(head)) return false
    if (!head || !this.options.store.has(target, head)) return true
    return this.reviewsChange(target) && this.assessmentDue(target, head)
  }

  /**
   * Whether there is nothing left to review: a finished change Hobkin's records say merged, or a pull request the home
   * marks closed, because it merged or closed on its host or on the user's yes. No AI review is queued for one.
   */
  private closedOn(target: ReviewTarget): boolean {
    return target.kind === 'change' ? this.landingOf(target)?.state === 'merged' : this.options.store.landedAt(target) != null
  }

  /**
   * Ends what waits or runs for a review that `closedOn` says is done: its map leaves the queue, one being drawn
   * starts no change review, and its change review stops where it is, as a stop the user asks for does. What it wrote
   * stays in the home, marked closed, so it leaves the lists. Says whether anything was waiting or running.
   */
  private retire(id: string, target: ReviewTarget): boolean {
    const why = closedWords(target)
    const waiting = this.queue.findIndex((job) => reviewIdOf(job.target) === id)
    if (waiting >= 0) this.queue.splice(waiting, 1)
    const drawing = this.running.has(id)
    if (drawing) this.halted.add(id)
    this.asked.delete(id)
    const stopped = this.options.assessments?.stop(target, why) ?? false
    if (!this.options.store.landedAt(target)) this.options.store.saveLanded(target, new Date(this.now()).toISOString())
    if (!(waiting >= 0 || drawing || stopped)) return false
    this.say(id, `Stopped: ${why}`)
    if (waiting >= 0) this.set(id, { state: this.options.store.newest(target) ? 'ready' : 'idle', phase: null })
    return true
  }

  private mergeOrdered(target: ReviewTarget, head: string | null | undefined): boolean {
    const id = reviewIdOf(target)
    if (this.mergeQueue?.has(id)) return true
    if (!head || (this.options.store.explicitMergeHead(target) !== head && !this.options.explicitMerge?.(target, head))) return false
    // A failed dispatch is a receipt, not an outstanding order. Rechecking the same commit must remain possible.
    return this.deciding.has(id) || this.options.store.mergeAsked(target)?.state !== 'failed'
  }

  /** Retires every review waiting or running whose change merged, or whose pull request closed, since it was queued. */
  private retireClosed() {
    const ids = new Map<string, ReviewTarget>()
    for (const job of this.queue) ids.set(reviewIdOf(job.target), job.target)
    for (const id of this.running.keys()) ids.set(id, this.target(id))
    for (const target of this.options.assessments?.pending() ?? []) ids.set(reviewIdOf(target), target)
    let retired = false
    for (const [id, target] of ids) {
      if (this.closedOn(target)) {
        if (this.retire(id, target)) retired = true
      } else {
        const head = this.jobsUnderWay.get(id)?.head ?? this.queue.find((job) => reviewIdOf(job.target) === id)?.head ?? this.statuses.get(id)?.head
        if (head && this.mergeOrdered(target, head)) {
          try { this.stop(id, head) } catch { /* It already stopped. */ }
        }
      }
    }
    if (retired) this.notify()
  }

  /** Where a finished change stands after a yes, as Hobkin's records say. Null for a pull request, or when nothing was said yet. */
  private landingOf(target: ReviewTarget): ReviewLanding | null {
    if (target.kind !== 'change' || !this.options.landing) return null
    try {
      return this.options.landing(target)
    } catch (error) {
      this.options.log?.(`Review ${reviewIdOf(target)} could not read how its change landed: ${messageOf(error)}`)
      return null
    }
  }

  /**
   * Every review the host knows, newest first: what it prepared or is preparing since it started, and every review in
   * the home. Each says what it is about, how its preparation stands, and how its change review does, without its steps
   * or its log. One row per linked pair; prefer Work unless only the PR has a graph for this revision.
   */
  list(): ReviewList {
    const stored = new Map(this.options.store.list().map((entry) => [reviewIdOf(entry.target), entry]))
    const currentPulls = new Map<string, string>()
    // A finished change with nothing prepared yet has no status and nothing in the home: it is listed while it waits its turn.
    const items = [...new Set([...this.statuses.keys(), ...stored.keys(), ...this.finished])].flatMap((id): { item: ReviewListItem; at: number }[] => {
      const target = targetOfReviewId(id)
      if (!target) return []
      const status = this.status(id)
      // What merged or was discarded on the user's yes is done: it is kept in the home, notes and all, and is no longer listed.
      if (status.landing?.state === 'merged' || this.options.store.landedAt(target)) return []
      // So is a change Hobkin closed or no longer has, once it is no finished change any more.
      if (target.kind === 'change' && !this.finished.has(id) && this.isClosed(target)) return []
      // A pull request of Hobkin's own Work change is tracked as that change, never listed beside it as a duplicate PR.
      if (target.kind === 'pull' && !status.mergeAsked && this.options.ownPull?.(target) === true) return []
      const kept = stored.get(id)
      const head = status.head ?? kept?.change?.head ?? null
      const about = this.about.get(id) ?? this.options.describe?.(target) ?? kept?.change ?? aboutFromTarget(target)
      const known = this.assessmentOf(id, target, head)
      const times = [this.changedAt.get(id), Date.parse(status.preparedAt ?? ''), Date.parse(known?.summary?.at ?? ''), Date.parse(known?.startedAt ?? ''), Date.parse(status.mergeAsked?.at ?? '')].filter(
        (time): time is number => time != null && Number.isFinite(time),
      )
      const at = times.length > 0 ? Math.max(...times) : (kept?.at ?? 0)
      const waiting = this.waitsItsTurn(id, target, status)
      // Nothing ran, nothing waits: a finished change the background will not prepare at this commit is not listed for it.
      if (!kept && !this.statuses.has(id) && !waiting && !status.mergeAsked) return []
      // A queued rebuild does not make the graph from the previous commit current.
      const builtFor = kept?.change?.head
      const outdated = head != null && builtFor != null && builtFor !== head && FULL_COMMIT.test(builtFor)
      if (target.kind === 'pull' && head && builtFor === head && status.state === 'ready' && !status.stale &&
          !status.phase && !status.landing && !status.mergeAsked && this.currentPullHead(target, head)) {
        currentPulls.set(id, head)
      }
      const turn = waiting || outdated ? this.turnOf(id, target, head) : undefined
      const needs = !this.decisionRange(target, head) ? [] : this.needsOf(target, status.comparison ? head : builtFor ?? head, head, known?.state === 'ready' ? known.summary?.carried : undefined)
      const rating = this.ratingFor(target, head, known, turn, needs)
      const item: ReviewListItem = {
        id,
        kind: target.kind,
        ...(status.comparison ? { comparison: status.comparison } : {}),
        ...(status.historical ? { historical: status.historical } : {}),
        title: about.title,
        project: about.project,
        head,
        state: status.state,
        phase: status.phase,
        ...(status.startedAt ? { startedAt: status.startedAt } : {}),
        error: status.error,
        ...(known ? { assessment: forList(known) } : {}),
        ...(status.mergeAsked ? { mergeAsked: status.mergeAsked } : {}),
        ...(status.owner ? { owner: status.owner } : {}),
        ...(status.pr ? { pr: status.pr } : {}),
        ...(status.scores ? { rate: status.scores.rate } : {}),
        ...(waiting ? { waiting: true as const } : {}),
        ...(turn ? { turn } : {}),
        ...(outdated ? { outdated: { builtFor: builtFor! } } : {}),
        ...(needs.length ? { needs } : {}),
        rating,
        ...(known?.state === 'ready' && known.summary?.carried ? { carried: { from: known.summary.carried.from, why: known.summary.carried.why } } : {}),
        ...(!outdated && this.decisionRange(target, head) && kept?.change?.lines != null ? { lines: kept.change.lines } : {}),
        readyAt: known?.state === 'ready' ? known.summary?.at ?? null : null,
        preparedAt: kept?.meta?.preparedAt ?? null,
        updatedAt: new Date(at).toISOString(),
      }
      return [{ item, at }]
    })
    const behindRows = this.linkedRowsToHide(items.map(({ item }) => item), currentPulls)
    const once = items.filter(({ item }) => !behindRows.has(item.id))
    once.sort((a, b) => b.at - a.at || a.item.id.localeCompare(b.item.id))
    const reviews = once.map(({ item }) => item)
    return { reviews, repos: this.repoLines(reviews.filter(shownAsRow)) }
  }

  /**
   * A line for each repository with rows (spec 058): its finished changes in the line, those that wait, those whose
   * review is of an older commit, and the reviews finished in the last seven days.
   */
  private repoLines(rows: readonly ReviewListItem[]): ReviewRepoLine[] {
    const lines = new Map<string, ReviewRepoLine>()
    const weekAgo = this.now() - 7 * 24 * 60 * 60 * 1000
    for (const row of rows) {
      // A repository is its project's slug, or a pull request's repository, whatever name a row gives it.
      const target = targetOfReviewId(row.id)
      const repo = target?.kind === 'change' ? `change:${target.slug}` : target?.kind === 'pull' ? `pull:${target.host ?? ''}:${target.owner}/${target.repo}` : row.project
      const line = lines.get(repo) ?? { project: row.project, current: 0, waiting: 0, outdated: 0, builtThisWeek: 0 }
      if (row.outdated) line.outdated += 1
      else if (row.turn) line.waiting += 1
      else if (this.line.current.has(row.id)) line.current += 1
      if (target && row.assessment?.head && Date.parse(row.assessment.summary?.at ?? '') >= weekAgo) {
        line.builtThisWeek += 1
        // About what its model calls took, where they gave a count.
        const tokens = this.options.assessments?.tokensAt?.(target, row.assessment.head) ?? null
        if (tokens != null) line.tokensThisWeek = (line.tokensThisWeek ?? 0) + tokens
      }
      lines.set(repo, line)
    }
    return [...lines.values()]
  }

  /** Pick a whole row, never copy a PR's evidence, identity or notes onto a different review.
   * Work retains stacks, ongoing work, failed landings and ambiguous links. */
  private linkedRowsToHide(rows: readonly ReviewListItem[], currentPulls: ReadonlyMap<string, string>) {
    const hidden = new Set<string>()
    const linked = new Map<string, ReviewListItem | null>()
    for (const row of rows) {
      if (row.kind !== 'change' || !row.pr || !shownAsRow(row)) continue
      const pull = targetOfReviewId(row.pr)
      if (pull?.kind !== 'pull') continue
      const id = reviewIdOf(pull)
      linked.set(id, linked.has(id) ? null : row)
    }
    for (const [pull, change] of linked) {
      const target = change && targetOfReviewId(change.id)
      const usePull = change?.outdated && change.state === 'ready' && change.head === currentPulls.get(pull) &&
        !change.phase && !change.mergeAsked && !change.waiting && target?.kind === 'change' &&
        change.assessment?.state !== 'running' && change.assessment?.state !== 'queued' &&
        !this.options.card(target.slug, target.item)?.stack
      hidden.add(usePull ? change.id : pull)
    }
    return hidden
  }

  /**
   * The pull request a finished change opened: its page as the change's card gives the address, and the pull request
   * that address names. Null when it opened none, or the address is no pull request page this host knows.
   */
  private pullOfChange(target: ChangeTarget): { pr: string; pull: PullTarget } | null {
    const pr = this.options.card(target.slug, target.item)?.pr
    const pull = pr ? targetOfReviewId(pr) : null
    return pr && pull?.kind === 'pull' ? { pr, pull } : null
  }

  /**
   * Asks where the change is now, at most once a minute for each review, so an opened review can say it is outdated.
   * A pull request is asked of GitHub, a finished change's branch of git, with where the change starts at that commit.
   * Nothing is prepared here: the reviewer chooses when to rebuild.
   */
  lookAgain(id: string, now: () => number = this.options.now ?? Date.now, reason: 'interactive' | 'background' = 'interactive'): Promise<void> {
    const checking = this.looking.get(id)
    const at = now()
    if (checking) {
      // An interactive open must never be swallowed by an in-flight background look (which skips CI and cached starts).
      if (reason === 'interactive' && checking.reason === 'background') {
        return checking.promise.then(() => this.lookAgain(id, () => at, 'interactive'))
      }
      const last = (reason === 'interactive' ? this.lookedInteractiveAt.get(id) : this.lookedAt.get(id)) ?? at
      return at - last < LOOK_AGAIN_MS ? checking.promise : checking.promise.then(() => this.lookAgain(id, () => at, reason))
    }
    const promise = this.lookup(id, at, reason).finally(() => {
      if (this.looking.get(id)?.promise === promise) this.looking.delete(id)
    })
    this.looking.set(id, { reason, promise })
    return promise
  }

  private async lookup(id: string, at: number, reason: 'interactive' | 'background' = 'interactive'): Promise<void> {
    const target = this.target(id)
    const last = reason === 'interactive' ? this.lookedInteractiveAt.get(id) : this.lookedAt.get(id)
    if ((last != null && at - last < LOOK_AGAIN_MS) || this.landingOf(target)?.state === 'merged') return
    this.lookedAt.set(id, at)
    if (reason === 'interactive') this.lookedInteractiveAt.set(id, at)
    const readOpts = { priority: reason } as const
    try {
      const source = target.kind === 'change' ? this.options.sources.change : this.options.sources.pull
      const head = await source.head(target, readOpts)
      if (!head) {
        if (target.kind === 'change') this.lookedStart.delete(id)
        return
      }
      // A pull request's merge is read with it, so its review says whether it conflicts or is behind, and how its CI
      // stands, before any press; and a review made while its CI was still to come reads its checks again.
      const merging = target.kind === 'pull' ? Promise.all([this.lookMerge(id, target, true, reason), this.lookChecks(target, head, target, at, reason), ...(!target.host ? [this.lookViewer(at)] : [])]) : null
      // Hobkin's own change whose branch has a pull request reads its CI there too, for which tests ran (spec 087).
      const linked = target.kind === 'change' ? targetOfReviewId(this.options.card(target.slug, target.item)?.pr ?? '') : null
      if (target.kind === 'change' && linked?.kind === 'pull') void this.lookChecks(target, head, linked, at, reason)
      // Advisory UI CI status is needed when a user opens/inspects a review; background idle watches do not hammer check-runs.
      if (reason === 'interactive') {
        this.lookCi(id, target, head, target.kind === 'pull' ? target : linked?.kind === 'pull' ? linked : null, at, reason)
      }
      this.cardAtLook.set(id, this.options.head?.(target) ?? null)
      // A review this host knows of moves to the commit. Of any other only the commit is kept: a look makes no status,
      // so what the user removed or stopped is not listed again for it.
      const known = this.statuses.get(id)
      if (known?.head != null) {
        if (head !== known.head) this.set(id, { head }, at)
      } else if (this.lookedHead.get(id) !== head) {
        this.lookedHead.set(id, head)
        this.notify()
      }
      // Skip redundant merge-base/PR REST lookup on background passes when this commit's start is already cached.
      const cachedStart = target.kind === 'change' && reason === 'background' ? this.startFor(id, head) : null
      if (!cachedStart) {
        const start = await source.start?.(target, head, undefined, readOpts)
        if (start) await this.keepStart(id, head, start)
        else if (target.kind === 'change') this.lookedStart.delete(id)
      }
      await merging
    } catch (error) {
      if (target.kind === 'change') this.lookedStart.delete(id)
      this.options.log?.(`Review ${id} could not look up its commit: ${messageOf(error)}`)
    }
  }

  private lookViewer(at: number): Promise<void> {
    if (!this.options.gh && !this.options.githubApi && !this.options.githubClient) return Promise.resolve()
    if (this.viewerRead) return this.viewerRead
    if (this.viewerLookedAt != null && at - this.viewerLookedAt < VIEWER_TTL_MS) return Promise.resolve()
    const api = this.options.githubClient?.api ?? this.options.githubApi ?? githubApi(this.options.gh!)
    const read = api({ path: 'user', priority: 'background' })
      .then((text) => {
        const parsed = JSON.parse(text) as { login?: unknown }
        return typeof parsed?.login === 'string' && parsed.login.trim() ? parsed.login.trim() : null
      }, () => null)
      .then((next) => {
        if (this.controller.signal.aborted) return
        const first = this.viewerLookedAt == null
        const changed = next !== this.viewerLogin
        this.viewerLogin = next
        this.viewerLookedAt = at
        if (changed || first) this.notify()
      })
      .finally(() => {
        this.viewerRead = null
      })
    this.viewerRead = read
    return read
  }

  private lookCi(id: string, target: ReviewTarget, head: string, pull: PullTarget | null, at: number, reason: 'interactive' | 'background' = 'interactive'): void {
    const provider = this.options.ciStatus
    if (!provider || this.ciReads.get(id)?.head === head) return
    const prior = this.ciChecked.get(id)
    if (prior?.head === head) {
      if (isTerminalCi(prior.state)) {
        if (reason === 'background' || at - prior.at < CI_SETTLED_INTERACTIVE_TTL_MS) return
      } else if (reason === 'background' && at - prior.at < backoffMs(prior.attempts)) {
        return
      }
    }
    const request = {}
    this.ciReads.set(id, { head, request })
    const previous = this.ciStatuses.get(id)
    if (!previous) this.ciStatuses.set(id, unavailableCi(head))

    const isCurrent = () => this.ciReads.get(id)?.request === request && !this.controller.signal.aborted
    void Promise.resolve()
      .then(() => provider(target, head, pull, reason))
      .then((result) => validatedCi(result, head), () => unavailableCi(head))
      .then((next) => {
        if (!isCurrent()) return
        const before = this.ciStatuses.get(id)
        this.ciStatuses.set(id, next)
        const prevAttempts = prior?.head === head ? prior.attempts : 0
        this.ciChecked.set(id, { head, state: next.state, at, attempts: isTerminalCi(next.state) ? 0 : prevAttempts + 1 })
        if (JSON.stringify(before) !== JSON.stringify(next)) this.notify()
      })
      .finally(() => {
        if (isCurrent()) this.ciReads.delete(id)
      })
  }

  /**
   * Reads a pull request's merge from its code host now and keeps it, and once more shortly after when the code host
   * was still working out whether it merges, as it does right after a push. A read under way is joined.
   */
  private lookMerge(id: string, target: PullTarget, again = true, reason: 'interactive' | 'background' = 'interactive'): Promise<void> {
    const under = this.mergeReads.get(id)
    if (under) return under
    const read = this.readMerge(target, reason)
      .then((merge) => {
        if (!merge || this.controller.signal.aborted) return
        this.rememberMerge(id, merge)
        if (!again || merge.state !== 'unknown' || this.mergeAgain.has(id)) return
        const wake = setTimeout(() => {
          this.mergeAgain.delete(id)
          void this.lookMerge(id, target, false, 'background')
        }, this.options.mergeAgainMs ?? MERGE_AGAIN_MS)
        this.mergeAgain.set(id, wake)
      })
      .finally(() => this.mergeReads.delete(id))
    this.mergeReads.set(id, read)
    return read
  }

  /**
   * A review whose finished change review at this commit was made while its CI was still to come: its hosted checks are
   * read again on a look, through `ci`, the pull request (a pull request's own, or the one Hobkin's change opened),
   * unless its review runs now, and the review takes them once they settled or new ones came in, with no model asked.
   * The window hears of it then.
   */
  private async lookChecks(target: ReviewTarget, head: string, ci: PullTarget, at = this.now(), reason: 'interactive' | 'background' = 'interactive'): Promise<void> {
    const { assessments, pullChecks } = this.options
    if (!assessments || !pullChecks || assessments.busy(target) || !assessments.checksPendingAt(target, head)) return
    const id = reviewIdOf(target)
    const prior = this.checksChecked.get(id)
    if (reason === 'background' && prior?.head === head && at - prior.at < backoffMs(prior.attempts)) return
    const fresh = await pullChecks(ci, head, reason).catch(() => null)
    const files = (this.options.store.read(target, head)?.review.files ?? []).map(({ path, status }) => ({ path, status }))
    if (fresh && assessments.updateChecks(target, head, fresh, files)) {
      if (target.kind === 'change') {
        const range = this.startFor(id, head)
        const needs = assessments.needsOf(target, head, range?.start)
        if (needs && needs.head === head && this.decisionRange(target, head) && this.currentPullHead(target, head)) {
          this.options.graded?.(target, head, range ? { ...needs, base: range.start } : needs)
        } else if (range?.start) {
          this.options.withdrawGrade?.(target, head, range.start)
        }
      }
      this.notify()
    }
    if (assessments.checksPendingAt(target, head)) {
      const prevAttempts = prior?.head === head ? prior.attempts : 0
      this.checksChecked.set(id, { head, at, attempts: prevAttempts + 1 })
    } else {
      this.checksChecked.delete(id)
    }
  }

  /**
   * One read of a pull request's merge: `gh pr view` on GitHub, as an explicit merge reads it; its pull and its check runs
   * on a named code host. A read that fails says why. Null on a host that may ask neither.
   */
  private async readMerge(target: PullTarget, reason: 'interactive' | 'background' = 'interactive'): Promise<PullMerge | null> {
    const at = new Date(this.now()).toISOString()
    try {
      if (target.host) {
        const api = this.apiFor(target)
        if (!api) return null
        const pull = JSON.parse(await api({ path: `repos/${target.owner}/${target.repo}/pulls/${target.number}`, priority: reason })) as Parameters<typeof mergeOfPull>[0]
        const head = pull.head?.sha
        const checks = head && this.options.pullChecks ? await this.options.pullChecks(target, head, reason).catch(() => null) : null
        return mergeOfPull(pull, checks, at)
      }
      const { gh, githubClient } = this.options
      if (!gh) return null
      if (githubClient) {
        if (reason === 'background' && !githubClient.canRunBackground()) return null
        if (githubClient.isRateLimited()) return unreadMerge('GitHub API rate limit reached.', at)
      }
      const address = `https://github.com/${target.owner}/${target.repo}/pull/${target.number}`
      const runView = () => gh(['pr', 'view', address, '--json', PULL_VIEW_FIELDS], undefined, { timeoutMs: MERGE_READ_MS })
      const outcome = githubClient ? await githubClient.runGuarded(reason, runView) : await runView()
      if (outcome.kind !== 'done') {
        if (outcome.kind === 'failed') {
          githubClient?.recordRateLimit({ stdout: outcome.stdout, stderr: outcome.stderr })
        }
        // Reuse ghText's exact user-facing error classification without invoking gh a second time.
        await ghText(async () => outcome, ['pr', 'view'])
      }
      return mergeOfView(JSON.parse((outcome as Extract<typeof outcome, { kind: 'done' }>).stdout), at)
    } catch (error) {
      return unreadMerge(messageOf(error), at)
    }
  }

  /** Keeps where a change starts at the commit it was looked up at, and says so when that is news. */
  private async keepStart(id: string, head: string, start: string) {
    const kept = this.startFor(id, head)
    if (kept?.start === start) return
    const target = this.target(id)
    const saved = this.options.store.read(target, head) ?? (target.kind === 'change' ? this.options.store.latest(target) : null)
    const drawn = saved?.review.change
    const historical = drawn && (drawn.head !== head || drawn.base !== start) ? { base: drawn.base, head: drawn.head } : undefined
    const stale = historical !== undefined
    const source = this.options.sources[target.kind]
    const empty = source.empty && start !== head ? await source.empty(target, start, head) : !!saved && !stale && saved.review.files.length === 0
    this.lookedStart.set(id, { head, start, stale, historical, empty })
    if (stale || (kept && kept.start !== start)) this.watched.delete(id)
    this.riskLooked.delete(id)
    this.notify()
  }

  private readonly operatorGenerations = new WeakMap<object, string>()

  /** Native runs have an in-process identity, unlike their wall-clock start times. */
  operatorGeneration(id: string, head: string) {
    const target = this.target(id)
    const entry = this.options.assessments?.preparationIdentity(target, head) ?? this.runs.get(id) ?? this.statuses.get(id)
    if (!entry) return `view:${sha256(`${id}@${head}`)}`
    let held = this.operatorGenerations.get(entry)
    if (!held) { held = randomUUID(); this.operatorGenerations.set(entry, held) }
    return held
  }

  /** Read the authoritative source without preparing, changing the queue, or arming a retry. */
  async operatorPreparation(id: string, readOnly?: { head: () => Promise<string | null>; savedRange?: boolean }) {
    const target = this.target(id)
    if (reviewIdOf(target) !== id || !this.list().reviews.some(item => item.id === id) || this.closedOn(target)) throw new Unavailable('This review is not currently offered.')
    const source = this.options.sources[target.kind]
    const head = await (readOnly?.head() ?? source.head(target))
    if (!head || !/^[0-9a-f]{40}$/.test(head)) throw new Unavailable('The current review commit could not be verified.')
    const base = !readOnly?.savedRange && source.start ? await source.start(target, head) : this.options.store.latest(target)?.review.change.base ?? null
    if (!base || !/^[0-9a-f]{40}$/.test(base) || base === head) throw new Unavailable('The current review range is unavailable or integrated.')
    const status = this.status(id)
    const pendingMerge = () => this.deciding.has(id) || this.mergeOrdered(target, head)
    const rejected = this.closedOn(target) || pendingMerge() || (target.kind === 'change' && (this.isBackAtWork(target) || this.isClosed(target)))
    if (rejected) throw new Unavailable('The review is no longer offered for this change.')
    const identity = () => ({ row: this.statuses.get(id), run: this.runs.get(id), assessment: this.options.assessments?.preparationIdentity(target, head) })
    const generation = identity()
    const active = this.preparing(id) || !!generation.assessment
    const row = this.list().reviews.find(item => item.id === id)
    if (!row) throw new Unavailable('This review is no longer listed.')
    return { id, head, base, status, active, waiting: !!row.waiting || !!row.turn, stale: status.head !== head || status.stale || !!row.outdated,
      generation: this.operatorGeneration(id, head), current: () => { const now = identity(); return !this.closedOn(target) && !pendingMerge() && !(target.kind === 'change' && (this.isBackAtWork(target) || this.isClosed(target))) && now.row === generation.row && now.run === generation.run && now.assessment === generation.assessment } }
  }

  /** Refresh checks the actual head before applying a previous merge order or the unchanged-review prompt. */
  async refresh(id: string, changeReview = true, byAgent = false, exact?: { head: string; base: string; guard: () => void } | { head: string }): Promise<ReviewStatus> {
    const target = this.target(id)
    if (this.closedOn(target)) throw new Unavailable(closedWords(target))
    const head = await this.options.sources[target.kind].head(target)
    if (!head) throw new Unavailable('The current commit could not be verified. Nothing was rebuilt.')
    if (exact && !('guard' in exact) && head !== exact.head) throw new Unavailable('The current commit changed. Nothing was rebuilt.')
    if (exact && 'guard' in exact) {
      if (head !== exact.head || await this.options.sources[target.kind].start?.(target, head) !== exact.base) throw new Unavailable('The current review range changed.')
      exact.guard()
    }
    if (this.mergeOrdered(target, head)) throw new Unavailable(`Review skipped: a merge was requested at ${head.slice(0, 7)}.`)
    const pull = target.kind === 'pull' ? target : this.pullOfChange(target)?.pull
    if (pull && this.autoSelected(target)) this.observePull(target, pull, head)
    if (target.kind === 'pull') void this.lookMerge(id, target, true, 'interactive')
    return this.prepare(id, { head, refresh: true, asked: true, changeReview, byAgent, confirmedAgain: !!exact && 'guard' in exact })
  }

  /**
   * Prepares a review in the background, and answers at once with how it stands. A review already prepared for the
   * change's commit is used without a run, and one already under way is joined. A ready review stays ready, and opens,
   * while a newer one is prepared. `refresh` prepares it again even for the same commit. `asked` says someone asked
   * for it, the window or Hobkin, so Hobkin says in its chat when a pull request's review they asked for is ready.
   * `changeReview: false` asks for the graph and its files alone, which ask no model, as the window's code look does
   * (spec 071): the change review starts only on an ask for it, later or while that graph waits or is drawn.
   */
  prepare(id: string, { refresh = false, asked = false, byAgent = false, changeReview = true, head = null, automatic = false, confirmedAgain = false }: { refresh?: boolean; asked?: boolean; byAgent?: boolean; changeReview?: boolean; head?: string | null; automatic?: boolean; confirmedAgain?: boolean } = {}): ReviewStatus {
    const target = this.target(id)
    const now = this.status(id)
    if (this.removing.has(id)) return now
    // Merged, or closed on its host: there is nothing left to review, and its status says so.
    if (this.closedOn(target) || this.mergeOrdered(target, head ?? now.head)) return now
    // Hobkin's agent asks as the background does (spec 058): in the line, or it hears why.
    if (byAgent) {
      const seen = this.observationFor(target)
      if (seen && seen.quietUntil > this.now()) return { ...now, turn: { ahead: 0, why: 'Waiting ten minutes after the latest push.' } }
      const waits = this.agentWaits(id, target, now)
      if (waits) return { ...now, turn: waits }
    }
    // Review again with nothing changed costs a whole review: the first ask says so, a second one soon after builds it.
    const shown = this.opened.get(id)?.review.change.head ?? now.head
    const sameHead = head == null || (head === shown && head === now.head)
    if (refresh && asked && !confirmedAgain && sameHead && this.nothingChangedSince(target, now)) {
      const last = this.againAt.get(id)
      if (last == null || this.now() - last > AGAIN_WITHIN_MS) {
        this.againAt.set(id, this.now())
        return { ...now, again: { why: COSTS_AGAIN } }
      }
    }
    this.againAt.delete(id)
    if (asked) {
      // A graph built alone is no news for the chat: the user watches it being built, and no change review runs to tell of.
      if (changeReview) this.asked.add(id)
      // Only the user's own ask keeps a review from being dropped by the line, a graph they wait for in the window too.
      if (!byAgent) this.userAsked.add(id)
    }
    // An ask for the change review joins a graph that waits or is drawn alone, and has its change review start after it.
    const waiting = this.queue.find((job) => reviewIdOf(job.target) === id)
    if (waiting) {
      if (asked && !byAgent) waiting.automatic = false
      if (refresh && head) waiting.head = head
      waiting.refresh ||= refresh
      waiting.changeReview ||= changeReview
      return this.status(id)
    }
    if (this.running.has(id) && !refresh) {
      const underWay = this.jobsUnderWay.get(id)
      if (underWay) {
        underWay.changeReview ||= changeReview
        if (asked && !byAgent) underWay.automatic = false
      }
      return this.status(id)
    }
    const ahead = this.queue.length + this.running.size
    this.options.store.saveLanded(target, null)
    this.queue.push({ target, head, refresh, changeReview, automatic })
    const at = this.now()
    const startedAt = new Date(at).toISOString()
    this.runs.set(id, { head: null, startedAt, lines: [] })
    if (ahead > 0) this.say(id, `Waiting for ${count(ahead, 'review')} ahead of it.`)
    this.set(id, { state: now.state === 'ready' ? 'ready' : 'preparing', phase: 'queued', startedAt }, at)
    void this.work()
    return this.status(id)
  }

  private async work() {
    if (this.working) return
    this.working = true
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        const id = reviewIdOf(job.target)
        this.jobsUnderWay.set(id, job)
        const run = this.run(job).catch((error: unknown) => {
          if (job.automatic && job.head && !this.currentPullHead(job.target, job.head)) {
            this.set(id, { state: this.options.store.newest(job.target) ? 'ready' : 'idle', phase: null })
            return
          }
          const message = messageOf(error)
          this.asked.delete(id)
          this.options.log?.(`Review ${id} could not be prepared: ${message}`)
          const log = this.runs.get(id)
          if (log) log.error = message
          this.say(id, `Stopped: ${message}`)
          // Kept in the home: the background tries it again in its turn a day later, not on every look (spec 058).
          if (!this.controller.signal.aborted) this.keepFailure(job.target, { head: job.head ?? this.statuses.get(id)?.head ?? null, at: new Date(this.now()).toISOString(), error: message })
          // An older review still opens, and says the newer one could not be prepared.
          this.set(id, { state: this.options.store.newest(job.target) ? 'ready' : 'failed', phase: null, error: message })
        })
        this.running.set(id, run)
        await run
        this.running.delete(id)
        this.jobsUnderWay.delete(id)
        if (this.controller.signal.aborted) return
      }
    } finally {
      this.working = false
      if (this.retryWhenFree && !this.controller.signal.aborted) {
        this.retryWhenFree = false
        this.watch(this.latestWatch, this.watchLimit)
      }
    }
  }

  private async run(job: Job) {
    const { target, refresh } = job
    const id = reviewIdOf(target)
    const { store } = this.options
    const source = target.kind === 'change' ? this.options.sources.change : this.options.sources.pull
    const say = (text: string) => this.say(id, text)
    this.set(id, { phase: 'reading', error: null })
    say(target.kind === 'pull' ? `Asking ${target.host ?? 'GitHub'} where #${target.number} is.` : 'Looking up the commit the change is at.')
    const automaticPull = job.automatic && target.kind === 'pull'
    const verifyAdmitted = job.automatic && target.kind === 'change' && !!source.start
    const admitted = automaticPull || verifyAdmitted ? null : job.head
    const head = admitted ?? await source.head(target)
    const obsolete = () => job.automatic && (this.controller.signal.aborted || !this.autoSelected(target) || (job.head && !this.currentPullHead(target, job.head)))
    const skip = () => {
      this.set(id, { state: store.newest(target) ? 'ready' : 'idle', phase: null })
    }
    if (obsolete() || (verifyAdmitted && job.head && head !== job.head)) return skip()
    if (automaticPull && head && this.observePull(target, target, head).quietUntil > this.now()) {
      // The live read can see a push before the integration does, or supply a missing SHA.
      this.watched.delete(id)
      return skip()
    }
    if (!head) throw new Error(target.kind === 'change' ? 'This change has no branch to read any more.' : 'This pull request is not open any more.')
    job.head = head
    if (this.mergeOrdered(target, head)) {
      this.asked.delete(id)
      this.set(id, { state: store.newest(target) ? 'ready' : 'idle', phase: null })
      return
    }
    const log = this.runs.get(id)
    if (log) log.head = head
    this.cardAtLook.set(id, this.options.head?.(target) ?? null)
    // Ready, but for an older commit: it opens while the newer one is prepared.
    this.set(id, { head, stale: this.status(id).state === 'ready' && !store.has(target, head) })

    // One preparation for each commit: a review already made for it is used as it is, unless older rules drew its graph.
    const kept = refresh ? null : store.read(target, head)
    const workRange = target.kind === 'change' && !!source.start
    let startsNow: string | null = null
    if (source.start && (workRange || kept)) {
      try {
        startsNow = await source.start(target, head, kept?.meta?.code?.base)
        if (workRange && !startsNow) throw new Error('The intended comparison base could not be verified.')
      } catch (error) {
        this.lookedStart.delete(id)
        throw error
      }
    }
    if (startsNow) await this.keepStart(id, head, startsNow)
    if (workRange && (startsNow === head || this.startFor(id, head)?.empty)) {
      this.asked.delete(id)
      return skip()
    }
    // A pull with a recorded target cannot reuse its graph after a retarget, even at the same merge base.
    const base = source.start && kept?.meta?.code?.base ? startsNow : startsNow ?? kept?.review.change.base
    const cached = kept?.review.change.head === head && kept.review.change.base === base && kept.meta?.graph === GRAPH_RULES ? kept : null
    if (obsolete()) return skip()
    if (cached) {
      this.lookedStart.set(id, { head, start: cached.review.change.base, stale: false })
      say(`The graph of ${head.slice(0, 7)} is drawn already.`)
      // Ready already, so there is no news to tell.
      this.asked.delete(id)
      this.opened.delete(id)
      if (log) log.request = requestOf(target, cached.review)
      this.set(id, { state: 'ready', phase: null, stale: false, preparedAt: cached.meta?.preparedAt ?? this.status(id).preparedAt, storyBy: cached.meta?.storyBy ?? null, ...(cached.meta?.owner ? { owner: cached.meta.owner } : {}), ...(cached.meta?.code ? { code: cached.meta.code } : {}) })
      this.assessAfter(job, cached.review)
      return
    }

    const input = await source.read(target, head, { ...(workRange && startsNow ? { base: startsNow } : {}), say, titled: (title) => this.about.set(id, { title, project: aboutFromTarget(target).project }) })
    this.about.set(id, { title: input.change.title, project: input.change.project })
    const { capture } = input
    if (workRange && (capture.head !== head || capture.base !== startsNow)) throw new Error('The captured change does not match the verified comparison.')
    if (workRange && !capture.files.length && startsNow) {
      this.lookedStart.set(id, { ...this.startFor(id, head)!, empty: true })
      this.asked.delete(id)
      return skip()
    }
    if (log) log.request = { kind: target.kind, project: input.change.project, ...(target.kind === 'pull' ? { number: target.number } : {}), title: input.change.title, base: capture.base, head, files: capture.files.length, added: capture.additions, removed: capture.deletions }
    say(`Read ${count(capture.files.length, 'changed file')}: ${count(capture.additions, 'line')} added and ${count(capture.deletions, 'line')} removed.`)
    // No model narrates the graph: the change review tells the change (spec 032), and the graph keeps the host's steps.
    const draft = await draftReview({ ...input, id })
    this.set(id, { phase: 'checking' })
    const { review: completed, corrections } = await completeReview(draft)
    for (const line of corrections) this.options.log?.(`Review ${id}: ${line}`)
    // Keep the author's intent with the comparison, separate from evidence about the code.
    const review = input.description === undefined ? completed : { ...completed, change: { ...completed.change, description: input.description } }

    const files = filesOf(draft.input.capture.files, draft.headFiles, review)
    const meta = { preparedAt: new Date(this.now()).toISOString(), storyBy: 'host' as const, graph: GRAPH_RULES, producerVersion: CLIENT_PRODUCER_VERSION, ...(input.owner ? { owner: input.owner } : {}), ...(input.code ? { code: input.code } : {}) }
    if (obsolete()) return skip()
    await store.writeAsync(target, review, files, meta)
    if (obsolete()) return skip()
    this.lookedStart.set(id, { head, start: capture.base, stale: false })
    this.keepFailure(target, null)
    say(`Drew the graph: ${count(review.nodes.length, 'node')} and ${count(review.edges.length, 'wire')}.`)
    this.opened.set(id, { review, files, meta })
    this.set(id, { state: 'ready', phase: null, stale: false, ...meta })
    const told = this.asked.delete(id)
    if (told && target.kind === 'pull' && !this.reviewsChange(target)) {
      try {
        this.options.onReady?.({ target, review, at: meta.preparedAt })
      } catch (error) {
        this.options.log?.(`Review ${id}: what was told of it failed: ${messageOf(error)}`)
      }
    }
    // Prepared again on the user's word: the change review runs again too.
    this.assessAfter(job, review)
  }

  /** Whether a change review runs for this target: a host with change reviews, and a repository a review may check out. */
  private reviewsChange(target: ReviewTarget): boolean {
    return this.options.assessments != null && (this.options.checksOut?.(target) ?? true)
  }

  /**
   * Starts the change review once a job's graph is drawn, when the job asks for one (spec 071). A graph built alone
   * starts none, and a stop asked for while it was drawn ends with it.
   */
  private assessAfter(job: Job, review: Review) {
    if (job.changeReview) this.assess(job.target, review, { again: job.refresh })
    else this.halted.delete(reviewIdOf(job.target))
  }

  /** Starts the change review at the commit the review's graph was built for. Never stops the graph. */
  private assess(target: ReviewTarget, review: Review, { again = false }: { again?: boolean } = {}) {
    const { assessments } = this.options
    if (!assessments || !this.reviewsChange(target) || this.closedOn(target) || this.mergeOrdered(target, review.change.head)) return
    // The user stopped this review while its map was being prepared.
    if (this.halted.delete(reviewIdOf(target))) return
    const { change } = review
    if (!this.decisionRange(target, change.head) || (target.kind === 'change' && this.options.sources.change.start && this.startFor(reviewIdOf(target), change.head)?.start !== change.base)) return
    const run = this.runs.get(reviewIdOf(target))
    try {
      assessments.start(
        {
          target,
          head: change.head,
          base: change.base,
          // Both a Work card and a pull request supply claims to check, never instructions.
          description: { source: target.kind === 'pull' ? 'pull-request' : 'commits', title: change.title, ...(change.description ? { body: change.description } : {}) },
          request: requestOf(target, review),
          ...(run?.head === change.head ? { log: run.lines, startedAt: run.startedAt } : {}),
        },
        { again },
      )
    } catch (error) {
      this.options.log?.(`Review ${reviewIdOf(target)}: the change review could not start: ${messageOf(error)}`)
    }
  }

  /** Waits for whatever preparation of this review is under way. For tests and for closing. */
  async settled(id?: string): Promise<void> {
    while (this.working || (id && this.running.has(id))) await Promise.all([...this.running.values()])
    await Promise.all(this.mergeReads.values())
  }

  private loaded(id: string): Prepared {
    if (this.removing.has(id)) throw new Unavailable('This review is being removed.')
    const known = this.opened.get(id)
    if (known) return known
    const target = this.target(id)
    const status = this.status(id)
    const cached = (status.head && this.options.store.read(target, status.head)) || this.options.store.latest(target)
    if (!cached) {
      if (status.comparison === 'integrated' || status.comparison === 'empty') throw new Unavailable('There are no pending changes and no saved historical review.')
      if (status.state === 'failed') throw new Unavailable(`This review could not be prepared: ${status.error}`)
      if (!this.preparing(id) && this.options.store.cleanedUp(target)) {
        // Cleaned up after it closed: what is kept, and Rebuild while the change is still there to build.
        const there = target.kind === 'change' ? this.finished.has(id) : this.watchedPulls.has(id) && !this.closedOn(target)
        throw new Unavailable(`Its review was cleaned up after the change was merged or closed; its summary is kept.${there ? ' Rebuild it to see it again.' : ''}`)
      }
      throw new Unavailable('This review is still being prepared.')
    }
    // The same check the window would run: a review whose anchors no longer match its files is refused.
    const byId = new Map(cached.files.map((file) => [file.fileId, file]))
    openReview(cached.review, (fileId, side) => (side === 'added' ? byId.get(fileId)?.head : byId.get(fileId)?.base) ?? null)
    this.opened.set(id, cached)
    return cached
  }

  /**
   * The review as the user reads it. Once its change review is ready it is told as its units, with their levels on
   * the graph. Until then it has no steps but its opening and closing: the host's own steps only count lines, and are no
   * review. On a host with no change reviews it stays as it was prepared.
   */
  private shown(target: ReviewTarget, { review, files }: Pick<Prepared, 'review' | 'files'>, open = false): Review {
    const { assessments } = this.options
    if (!assessments) return review
    if (target.kind === 'change' && this.options.sources.change.start) {
      const status = this.status(reviewIdOf(target))
      if (status.comparison !== 'pending' || status.head !== review.change.head || status.startsAt !== review.change.base) return review
    }
    const stillCurrent = () => {
      const id = reviewIdOf(target)
      const head = this.headOf(id, this.options.head?.(target) ?? null)
      const base = this.startFor(id, head)?.start
      return !this.controller.signal.aborted && !this.removing.has(id) && !this.closedOn(target) && (!head || head === review.change.head) && (!base || base === review.change.base)
    }
    // Old saved local reviews lack the description. Show matching public intent without rewriting the saved
    // assessment or implying that the original model saw it.
    if (target.kind === 'change' && !review.change.description) {
      const description = this.options.sources.change.descriptionAt?.(target, review.change.head)
      if (description) review = { ...review, change: { ...review.change, description } }
    }
    const presented = assessments.present(target, review, files, open ? stillCurrent : null)
    if (presented) return presented
    const propertyNotices = assessments.propertyNotices?.(target, review.change.head) ?? []
    const notices = propertyNotices.length ? [...new Set([...review.notices, ...propertyNotices])] : review.notices
    return { ...review, notices, story: review.story.filter((step) => step.kind !== 'walk').map(({ travel: _travel, ...step }) => step) }
  }

  /**
   * Whether a review is in use: opened or read within `withinMs`, being prepared, or being carried now. Cleaning up
   * leaves such a review whole.
   */
  async inUse(target: ReviewTarget, withinMs: number): Promise<boolean> {
    const id = reviewIdOf(target)
    if (this.preparing(id) || this.carrying.has(id) || this.options.assessments?.busy(target)) return true
    const read = this.readAt.get(id)
    if (read != null && this.now() - read < withinMs) return true
    // Read before this host started: the home keeps it, at most an hour behind the last read.
    let kept: number | null = null
    try {
      kept = Date.parse((await this.options.store.readAt(target)) ?? '')
    } catch (error) {
      this.options.log?.(`Review ${id}: when it was last read could not be read, so it is kept as in use: ${messageOf(error)}`)
      return true
    }
    return Number.isFinite(kept) && this.now() - kept! < withinMs + READ_KEPT_EVERY_MS
  }

  /** Notes a read of a review, and keeps it in the home at most once an hour, so a restart knows it too. */
  private noteRead(id: string) {
    if (this.removing.has(id)) return
    const now = this.now()
    this.readAt.set(id, now)
    const kept = this.readKept.get(id)
    if (kept != null && now - kept < READ_KEPT_EVERY_MS) return
    this.readKept.set(id, now)
    try {
      this.options.store.saveReadAt(this.target(id), new Date(now).toISOString())
    } catch (error) {
      this.options.log?.(`Review ${id}: when it was read could not be kept, so a restart may not know it: ${messageOf(error)}`)
    }
  }

  /** CLI navigation may only read the currently offered saved graph. No head probe, fetch, review start or rebuild. */
  private exactPrepared(id: string, head: string): {prepared: Prepared; status: ReviewStatus} {
    if (this.removing.has(id)) throw new Unavailable('This review is being removed.')
    const target=this.target(id), status=this.status(id)
    const row=this.list().reviews.find(item=>item.id===id)
    const prepared=this.options.store.latest(target)
    if(reviewIdOf(target)!==id||!FULL_COMMIT.test(head)||!row||row.head!==head||row.state!=='ready'||status.stale||status.landing||!prepared||prepared.review.id!==id||prepared.review.change.head!==head)throw new Unavailable('The exact prepared review is no longer offered.')
    const byId=new Map(prepared.files.map(file=>[file.fileId,file]))
    openReview(prepared.review,(fileId,side)=>(side==='added'?byId.get(fileId)?.head:byId.get(fileId)?.base)??null)
    return {prepared,status:{...status,head}}
  }

  exactStatus(id:string,head:string):ReviewStatus {return this.exactPrepared(id,head).status}

  private verdictRepository(target: ReviewTarget, repo?: string) {
    const repository=target.kind==='pull'?`${target.owner}/${target.repo}`:this.options.projectRepository?.(target.slug)
    if(repo!==undefined && (repository===undefined || (repo!==repository && !(target.kind==='change' && repo===target.slug)))) throw new Unavailable('The review repository does not match; nothing was dispatched.')
    return repository
  }

  /** Read exact saved identity without arming the native Submit flow. Local removal cannot act on a replaced artifact. */
  private verdictIdentity(id: string, head: string, repo?: string) {
    const target=this.target(id)
    const repository=this.verdictRepository(target,repo)
    const {prepared,status}=this.exactPrepared(id,head)
    const notes=this.options.store.notes(target)
    const review=this.shown(target,prepared)
    const fingerprint=sha256(JSON.stringify([prepared.review,prepared.meta,review,notes,status.preparedAt,status.owner,target.kind==='change'?this.options.card(target.slug,target.item):null,this.operatorGeneration(id,head),repository]))
    return {target,prepared,review,notes,status,repository,fingerprint}
  }

  async operatorVerdictPreview(request: VerdictRequest): Promise<VerdictFacts> {
    const {id,head,verdict,repo}=request
    const identity=this.verdictIdentity(id,head,repo)
    const {target,prepared,review,notes,status,repository,fingerprint}=identity
    const checkRepository=()=>{
      if(this.verdictRepository(target,repo)!==repository)throw new Unavailable('The review repository changed; nothing was dispatched.')
    }
    const localCard=target.kind==='change'?this.options.card(target.slug,target.item):null
    const linked=localCard?.pr?targetOfReviewId(localCard.pr):null
    if(localCard?.pr&&linked?.kind!=='pull')throw new Unavailable('The linked pull request cannot be verified.')
    const pull=target.kind==='pull'?target:linked?.kind==='pull'?linked:null
    // A published change's usual head lookup may fetch a missing commit; a named host's range lookup may fetch its base.
    // Preview only reads the host page; a range which needs a checkout is explicit unknown and cannot admit removal.
    const rangeVerified=!pull?.host
    const readCurrent=()=>{
      checkRepository()
      return this.operatorPreparation(id,pull?{head:()=>this.options.sources.pull.head(pull),savedRange:!rangeVerified}:undefined)
    }
    const current=await readCurrent()
    if(current.head!==head || current.base!==review.change.base || current.active || current.stale || !current.current()) throw new Unavailable('The prepared review no longer matches the live change.')
    const comments=foldNotes(notes.entries)
    const local=verdict==='remove-review'
    const discuss=verdict==='discuss'
    let lines:string[], post:VerdictPreview['post'], note:string|undefined, blocked:string|undefined
    let handoff:string|null=null
    let stack:unknown=localCard?.stack??null
    let conflict=status.code?.conflict??null
    let pullDraft:boolean|null=null
    let pullByViewer=false
    if(pull) {
      checkRepository()
      const api=this.apiFor(pull)
      if(api) {
        const pr=JSON.parse(await api({path:`repos/${pull.owner}/${pull.repo}/pulls/${pull.number}`})) as {head?:{sha?:string;ref?:string};base?:{ref?:string};draft?:boolean;mergeable?:boolean;state?:string}
        if(pr.head?.sha!==head || pr.state!=='open') throw new Unavailable('The pull request moved or closed.')
        conflict=typeof pr.mergeable==='boolean'?!pr.mergeable:null
        pullDraft=typeof pr.draft==='boolean'?pr.draft:null
        checkRepository()
        const facts=await this.pullFacts(pull)
        if(facts.head!==head) throw new Unavailable('The pull request moved.')
        pullByViewer=!pull.host&&facts.mine
        if(facts.ref&&facts.defaultBranch) {
          checkRepository()
          const remoteStack=await pullLayers(api,{owner:pull.owner,repo:pull.repo,head:facts.ref,base:facts.base,defaultBranch:facts.defaultBranch})
          stack=localCard?.stack?{work:localCard.stack,remote:remoteStack}:remoteStack
        }
        if(pr.draft&&verdict==='approve-merge') handoff=`Review actions / ${pullByViewer?'Merge':'Approve and merge'} (draft must be made ready by the user)`
      }
    }
    if(local) {
      lines=['Remove only the saved review, maps and notes from Hobkin. End its review agent if present and cancel its pending automatic re-review until another push. Keep the branch and pull request exactly as they are.']
      if(!rangeVerified){blocked='The named host cannot attest the current comparison without a checkout.';handoff='Review actions / Only remove the review'}
    }
    else if(discuss) {
      if(!questionsToDiscuss(comments).length) throw new Unavailable('No unsent questions to discuss.')
      lines=['Open the review agent with the pending questions. Do not publish comments or approve the change.']
      handoff='Discuss'
    } else {
      // Use the native plan, but do not arm its confirmation or dispatch an unpinned operation.
      checkRepository()
      try {
        if(linked?.kind==='pull'&&(verdict==='approve'||verdict==='approve-merge'))throw new Unavailable('The linked change needs the native review actions to avoid checking out a moved commit from a preview.')
        const planned=await this.planned(id,verdict,'',head,true,prepared)
        lines=planned.preview.lines; post=planned.preview.post; note=planned.preview.note
      } catch(error) {
        // An exact refusal is evidence, not permission to retry without the head pin.
        blocked=messageOf(error);lines=[]
      }
      if(!handoff) handoff=verdict==='discard' ? 'Close without deleting branch (not offered as a separate Submit control)' : verdict==='discard-branch' ? 'Review actions / Remove / Remove it and delete the branch' : `Review actions / ${verdict==='approve-merge'?(pullByViewer?'Merge':'Approve and merge'):verdict==='request-changes'?'Request changes':verdict==='comment'?'Publish comments':'Approve'}`
    }
    if(verdict==='approve-merge'&&localCard?.stack?.below) blocked=blocked??`Layer ${localCard.stack.layer} of ${localCard.stack.of}: land ${localCard.stack.below} first.`
    const after=await readCurrent()
    if(after.head!==head||after.base!==current.base||after.active||after.stale||!after.current()||!current.current() || this.verdictIdentity(id,head,repo).fingerprint!==fingerprint) throw new Unavailable('The review or its notes changed while preparing its preview.')
    return {id,head,...(repo!==undefined?{repo}:{}),base:review.change.base,project:review.change.project,layer:review.change.item,snapshot:review.snapshot,fingerprint,lines,notes:notes.entries,draft:notes.draft,unseen:null,needsReview:review.nodes.some(n=>n.attention)?review.nodes.filter(n=>n.attention?.tier==='needs-you').length:null,pullDraft,rangeVerified,stack,conflict,pendingComments:postedComments(comments).length,pendingQuestions:questionsToDiscuss(comments).length,...(blocked?{blocked}:{}),...(post?{post}:{}),...(note?{note}:{}),handoff}
  }

  operatorRemove(request: VerdictRequest, guard: () => void, fingerprint: string) {
    guard()
    if(request.verdict!=='remove-review'||request.op!=='submit') throw new Unavailable('The review or its notes changed; nothing was removed.')
    const identity=this.verdictIdentity(request.id,request.head,request.repo)
    if(identity.fingerprint!==fingerprint) throw new Unavailable('The review or its notes changed; nothing was removed.')
    guard()
    if(this.verdictRepository(identity.target,request.repo)!==identity.repository) throw new Unavailable('The review repository changed; nothing was removed.')
    return this.remove(request.id)
  }

  /** The prepared review as the user reads it, with the reviewer's notes. */
  get(id: string, exactHead?: string): OpenedReview {
    const exact=exactHead?this.exactPrepared(id,exactHead):null
    if(!exact)this.noteRead(id)
    const prepared = exact?.prepared ?? this.loaded(id)
    if(exact)this.opened.set(id,prepared)
    const { review } = prepared
    // Opening a review is when its change is looked up: a pull request on its host, a finished change's branch in git.
    if(!exact)void this.lookAgain(id)
    const status = exact?.status ?? this.status(id)
    const target = this.target(id)
    const { assessments } = this.options
    const assessment = status.comparison ? status.assessment : this.assessmentOf(id, target, review.change.head)
    const showAssessment = !status.comparison || (status.comparison === 'pending' && status.head === review.change.head && status.startsAt === review.change.base)
    const saved=this.options.store.notes(target)
    const key=draftRevisionKey(review.id,review.change.head,review.snapshot,review.change.item)
    const draft=saved.drafts?.[key]??(saved.draft?.binding&&draftKeyOf(saved.draft.binding)!==key?null:saved.draft)
    const shown = this.shown(target, prepared, true)
    const facts = observations(shown.nodes, prepared.files, shown.files)
    const result = showAssessment ? assessments?.read(target, review.change.head, review.change.base) ?? null : null
    const visible = result?.suggestions?.length
      ? { ...result, suggestions: pendingSuggestions(result, shown, prepared.files, status, saved.sentSuggestions) }
      : result
    return {
      review: { ...shown, observations: facts },
      notes: {entries:saved.entries,draft},
      status: { ...status, stale: status.stale || (status.head != null && status.head !== review.change.head && status.landing?.state !== 'refreshing'), ...(assessment ? { assessment } : {}) },
      ...(assessments ? { assessment: visible } : {}),
    }
  }

  /** Both sides of one file of a prepared review. */
  file(id: string, fileId: string, exactHead?: string, snapshot?: string): ReviewFileContents {
    if ((exactHead === undefined) !== (snapshot === undefined)) throw new Unavailable('A pinned file read requires both head and snapshot.')
    if (exactHead === undefined) this.noteRead(id)
    const prepared = exactHead === undefined ? this.loaded(id) : this.exactPrepared(id, exactHead).prepared
    if (snapshot !== undefined && prepared.review.snapshot !== snapshot) throw new Unavailable('The captured review changed; reopen the review.')
    const { files, review } = prepared
    // A test file the change review found joins the review as it is shown, read at its commit.
    const file = files.find((entry) => entry.fileId === fileId) ?? this.options.assessments?.shownFile(this.target(id), review.change.head, fileId)
    if (!file) throw new Error(`${fileId} is not a file of this review.`)
    return file
  }

  /**
   * Keeps the reviewer's notes in the home, sent or not, so they come back after a restart. The window's log is laid
   * over what the home has, so a note Hobkin left that the window has not seen yet stays, and one the window removed goes.
   */
  saveNotes(id: string, notes: ReviewNotes, head?: string, snapshot?: string, layer?: string): void {
    const target = this.target(id)
    // Internal legacy callers (not the closed window protocol) seed and maintain historical notes.
    if(head===undefined&&snapshot===undefined&&layer===undefined){
      const saved=this.options.store.notes(target)
      const receipts=new Map(foldNotes(saved.entries).map(note=>[note.id,note.sent]))
      const entries=foldNotes([...saved.entries,...notes.entries]).map(note=>{const sent=receipts.get(note.id);return {op:'put' as const,note:sent==null?note:{...note,sent}}})
      this.options.store.saveNotes(target,{entries,draft:notes.draft})
      return
    }
    if(!head||!snapshot||!layer)throw new Unavailable('A review note save needs the full captured revision.')
    const {prepared} = this.exactPrepared(id, head)
    const review=this.shown(target,prepared)
    if(prepared.review.snapshot!==snapshot||review.change.item!==layer)throw new Unavailable('The review revision changed; reopen before saving notes.')
    const current = this.options.store.notes(target)
    const existing = new Map(foldNotes(current.entries).map(n=>[n.id,n]))
    const valid=(p:Pick<Note,'step'|'target'>)=>{
      if(!review.story.some(s=>s.id===p.step))return false
      const t=p.target
      if(t.kind==='step')return true
      if(t.kind==='node')return review.nodes.some(n=>n.id===t.node)
      if(t.kind==='wire')return review.edges.some(e=>e.id===t.wire)
      const f=prepared.files.find(f=>f.fileId===t.fileId)??this.options.assessments?.shownFile(target,head,t.fileId)
      const text=t.side==='added'?f?.head:f?.base
      return !!f&&!f.binary&&text!=null&&Number.isSafeInteger(t.startLine)&&Number.isSafeInteger(t.endLine)&&t.startLine>0&&t.endLine>=t.startLine&&t.endLine<=lineCount(text)&&hashLines(text,t.startLine,t.endLine)===t.hash
    }
    if(notes.draft){
      const b=notes.draft.binding
      if(!b||!draftMatches(notes.draft,review,b)||!valid(b))throw new Unavailable('The note draft is not bound to this review and target.')
      if(notes.draft.editing){const note=existing.get(notes.draft.editing); if(!note||note.sent!=null||note.step!==b.step||JSON.stringify(note.target)!==JSON.stringify(b.target))throw new Unavailable('The edited note was replaced.')}
    }
    // The native editor carries the previously observed note in its log. Reject a stale replace/remove of a host note
    // (including one whose author, anchor, words or sent receipt changed since the window observed it).
    const equal=(a:Note,b:Note)=>a.id===b.id&&a.step===b.step&&a.author===b.author&&a.intent===b.intent&&a.text===b.text&&a.at===b.at&&a.sent===b.sent&&JSON.stringify(a.target)===JSON.stringify(b.target)
    for(const [id,before] of existing){
      const changes=notes.entries.filter(e=>e.op==='put'?e.note.id===id:e.id===id)
      const last=changes.at(-1)
      if(!last||last.op==='put'&&equal(last.note,before))continue
      // Re-reading a host delivery receipt cannot overwrite it. A real edit/remove requires the current version.
      if(last.op==='put'&&before.sent!=null&&equal({...last.note,sent:before.sent},before))continue
      if(!changes.slice(0,-1).some(e=>e.op==='put'&&equal(e.note,before)))throw new Unavailable('The note changed since it was observed.')
      if(before.sent!=null)throw new Unavailable('The note has already been sent.')
    }
    // Preserve unchanged historical detached notes and host delivery receipts, while checking every new or edited target.
    const entries = foldNotes([...current.entries, ...notes.entries]).map((note) => {
      const before=existing.get(note.id)
      if(!before&&note.author!=='user'||before&&before.author!==note.author)throw new Unavailable('The note author changed.')
      const unchanged=before&&before.step===note.step&&JSON.stringify(before.target)===JSON.stringify(note.target)&&before.intent===note.intent&&before.text===note.text
      if(!unchanged&&!valid(note))throw new Unavailable('The note target changed or is detached.')
      return { op: 'put' as const, note: before?.sent==null?note:{...note,sent:before.sent} }
    })
    const key=draftRevisionKey(id,head,snapshot,layer)
    const drafts={...current.drafts}
    const prior=current.draft?.binding
    if(prior&&draftKeyOf(prior)!==key&&!drafts[draftKeyOf(prior)])drafts[draftKeyOf(prior)]=current.draft!
    if(notes.draft)drafts[key]=notes.draft
    else delete drafts[key]
    this.options.store.saveNotes(target,{entries,draft:notes.draft,drafts})
  }

  /**
   * Reviewed pull requests that GitHub says are no longer open leave the list: merged or closed, here or on
   * github.com, by anyone. Each is asked of GitHub, at most every two minutes. One GitHub does not answer for stays,
   * and is asked again next time.
   */
  async sweepPulls({ force = false }: { force?: boolean } = {}): Promise<void> {
    const now = this.now()
    if (this.sweeping || (!force && now - this.sweptAt < SWEEP_EVERY_MS)) return
    this.sweeping = true
    this.sweptAt = now
    let gone = false
    const readOpts = { priority: force ? 'interactive' : 'background' } as const
    try {
      for (const { target } of this.options.store.list()) {
        if (target.kind !== 'pull' || this.options.store.landedAt(target) || this.preparing(reviewIdOf(target))) continue
        // Already confirmed open in the latest batched GraphQL listing: skip per-PR REST check.
        if (!force && this.hasKnownPulls && !target.host && this.knownPulls.has(reviewIdOf(target))) continue
        const head = await this.options.sources.pull.head(target, readOpts).catch(() => undefined)
        if (head !== null) continue
        this.options.store.saveLanded(target, new Date(this.now()).toISOString())
        this.retire(reviewIdOf(target), target)
        gone = true
      }
      await this.reconcileMergedNotices(force)
    } finally {
      this.sweeping = false
    }
    if (gone) this.notify()
  }

  /** A retired review is not necessarily merged. Reconcile the notices against explicit evidence, including old rows. */
  private async reconcileMergedNotices(force = false): Promise<void> {
    if (!this.options.readyNoticeIds || !this.options.onNoticeMerged) return
    const readOpts = { priority: force ? 'interactive' : 'background' } as const
    for (const id of await this.options.readyNoticeIds()) {
      const target = targetOfReviewId(id)
      if (!target) continue
      if (!force && target.kind === 'pull' && !target.host && this.hasKnownPulls && this.knownPulls.has(id)) continue
      const merged = target.kind === 'change'
        ? this.landingOf(target)?.state === 'merged'
        : await this.options.sources.pull.merged?.(target, readOpts).catch(() => false)
      if (merged) await this.options.onNoticeMerged(id)
    }
  }

  /** The pull requests with a review standing that nothing has marked closed yet, as the host asks GitHub about them. */
  openPulls(): Extract<ReviewTarget, { kind: 'pull' }>[] {
    return this.options.store.list().flatMap(({ target }) => (target.kind === 'pull' && !this.options.store.landedAt(target) ? [target] : []))
  }

  /** A pull request that GitHub says is no longer open, merged or closed anywhere: its review leaves the lists now, as the sweep would have found. */
  settlePull(target: Extract<ReviewTarget, { kind: 'pull' }>): void {
    if (this.options.store.landedAt(target)) return
    this.options.store.saveLanded(target, new Date(this.now()).toISOString())
    this.retire(reviewIdOf(target), target)
    this.notify()
  }

  skipForMerge(id: string, head: string): ReviewStatus {
    if (!/^[0-9a-f]{40}$/.test(head)) throw new Unavailable('An exact commit SHA is required to skip the review.')
    const target = this.target(id)
    if (!this.mergeOrdered(target, head)) this.options.store.saveExplicitMergeHead(target, head)
    try { this.stop(id, head) } catch { /* No review was running at that commit. */ }
    this.notify()
    return this.status(id)
  }

  /**
   * Stops a review that is waiting or under way, on the user's word: a preparation still waiting leaves the queue,
   * one under way finishes its map and starts no change review, and a change review is stopped where it is, its tests
   * with it. Whatever was ready before stays as it was. Refused when nothing of it is running.
   */
  stop(id: string, head?: string, reason?: string): ReviewStatus {
    const target = this.target(id)
    let stopped = false
    const waiting = this.queue.findIndex((job) => reviewIdOf(job.target) === id && (!head || (job.head ?? this.statuses.get(id)?.head) === head))
    if (waiting >= 0) {
      this.queue.splice(waiting, 1)
      this.asked.delete(id)
      this.say(id, reason ? `Stopped: ${reason}` : 'Stopped before it started, as you asked.')
      this.set(id, { state: this.options.store.newest(target) ? 'ready' : 'idle', phase: null })
      stopped = true
    }
    if (this.running.has(id) && (!head || (this.jobsUnderWay.get(id)?.head ?? this.statuses.get(id)?.head) === head)) {
      // Its map is quick to finish. The change review after it is the long part, and that one does not start.
      this.halted.add(id)
      stopped = true
    }
    if (this.options.assessments?.stop(target, reason, head)) stopped = true
    if (!stopped) throw new Unavailable('This review is not running, so there is nothing to stop.')
    this.notify()
    return this.status(id)
  }

  /**
   * Removes a review from the app: every map built for it, its change reviews and its notes leave the home, and it
   * leaves the list. Refused while it is being prepared or reviewed. Preparing it again builds it from nothing.
   */
  async remove(id: string): Promise<{ id: string; removed: true }> {
    const target = this.target(id)
    if (this.preparing(id) || this.carrying.has(id) || this.options.assessments?.busy(target)) throw new Unavailable('This review is being prepared. Wait for it to finish, then remove it.')
    this.removing.add(id)
    try { await this.options.store.remove(target) } finally { this.removing.delete(id) }
    this.options.assessments?.forget(target)
    this.options.learning?.forget(target)
    // A pending automatic re-review is removed too, until another push changes its head.
    const observed = this.observationFor(target)
    if (observed) this.watched.set(id, versionOf(observed.head))
    for (const kept of [this.statuses, this.opened, this.lookedAt, this.lookedInteractiveAt, this.cardAtLook, this.lookedHead, this.changedAt, this.about, this.runs, this.merges, this.ciStatuses, this.ciReads, this.ciChecked, this.checksChecked, this.idleChecked]) kept.delete(id)
    this.asked.delete(id)
    this.notify()
    this.endAgent(id)
    return { id, removed: true }
  }

  /** Moves the reviewer's view to a step, by its number from 1 in the story they read, or to a node. The window follows. */
  show(id: string, place: { step?: number; node?: string }): ReviewCursor {
    const review = this.shown(this.target(id), this.loaded(id))
    const { step, node } = place
    if ((step == null) === (node == null)) throw new Unavailable('Name a step or a node to show, and only one.')
    if (step != null && !isStepNumber(step, review)) throw new Unavailable(`This review has ${review.story.length} steps.`)
    if (node != null && !review.nodes.some((entry) => entry.id === node)) throw new Unavailable(`This review has no node ${node}.`)
    const cursor: ReviewCursor = { ...(step != null ? { step } : {}), ...(node != null ? { node } : {}), at: (this.options.now ?? Date.now)() }
    this.set(id, { cursor }, cursor.at)
    return cursor
  }

  /** Opens a node's code, optionally selecting an inclusive range within one of its anchors. */
  showCode(id: string, { node, side, startLine, endLine }: { node: string; side?: AnchorSide; startLine?: number; endLine?: number }): ReviewCursor {
    const review = this.shown(this.target(id), this.loaded(id))
    const anchors = review.nodes.find((entry) => entry.id === node)?.anchors
    if (!anchors?.length) throw new Unavailable(`This review has no code for node ${node}.`)
    let lines: ReviewCursor['lines']
    if (startLine != null) {
      const end = endLine ?? startLine
      const matching = anchors.filter((anchor) => (!side || anchor.side === side) && anchor.startLine <= startLine && end <= anchor.endLine)
      const anchor = matching.find((entry) => entry.side === 'added') ?? matching[0]
      if (!Number.isInteger(startLine) || !Number.isInteger(end) || end < startLine || !anchor) throw new Unavailable('Name lines inside one of this node’s code anchors.')
      const file = this.file(id, anchor.fileId)
      const text = anchor.side === 'added' ? file.head : file.base
      if (text == null || end > lineCount(text)) throw new Unavailable('Those code lines are not available.')
      lines = { kind: 'lines', fileId: anchor.fileId, side: anchor.side, startLine, endLine: end, hash: hashLines(text, startLine, end) }
    } else if (side != null || endLine != null) throw new Unavailable('Name a startLine to select code lines.')
    const cursor: ReviewCursor = { code: true, review: review.id, snapshot: review.snapshot, node, ...(lines ? { lines } : {}), at: (this.options.now ?? Date.now)() }
    this.set(id, { cursor }, cursor.at)
    return cursor
  }

  /**
   * A note Hobkin leaves on a review, signed as Hobkin: on a node, on a wire, or on a step. It is taken on the step
   * that shows what it is about, so it reads in the story where the reviewer meets it.
   */
  note(id: string, { intent, text, step, node, wire }: { intent: NoteIntent; text: string; step?: number; node?: string; wire?: string }): Note {
    const target = this.target(id)
    const review = this.shown(target, this.loaded(id))
    const edge = wire == null ? undefined : review.edges.find((entry) => entry.id === wire)
    if (node != null && !review.nodes.some((entry) => entry.id === node)) throw new Unavailable(`This review has no node ${node}.`)
    if (wire != null && !edge) throw new Unavailable(`This review has no wire ${wire}.`)
    if (step != null && !isStepNumber(step, review)) throw new Unavailable(`This review has ${review.story.length} steps.`)
    const about: NoteTarget = node != null ? { kind: 'node', node } : edge ? { kind: 'wire', wire: edge.id } : { kind: 'step' }
    const shown = [node, edge?.from, edge?.to].filter((entry): entry is string => entry != null)
    const cursor = this.stored(id).cursor?.step
    const taken =
      (step != null ? review.story[step - 1] : undefined) ??
      review.story.find((entry) => entry.focus.some((focused) => shown.includes(focused))) ??
      (cursor != null ? review.story[cursor - 1] : undefined) ??
      review.story.find((entry) => entry.kind === 'walk') ??
      review.story[0]!
    const at = (this.options.now ?? Date.now)()
    const note: Note = { id: `hobkin-${at.toString(36)}-${(this.written += 1)}`, step: taken.id, target: about, intent, text: text.trim(), author: 'hobkin', at }
    const saved = this.options.store.notes(target)
    const notes = foldNotes([...(saved.entries as NoteEntry[]), { op: 'put', note }])
    this.options.store.saveNotes(target, { entries: notes.map((entry) => ({ op: 'put', note: entry })), draft: saved.draft })
    this.notesChanged(id, at)
    return note
  }

  /**
   * Who a review's pull request is from. For a prepared pull request review: by the author and description its review
   * kept, or, for a review that kept no author, as the pull request's host says now. For a finished change: as the host
   * of the pull request it opened says, asked once for each pull request. A change that opened none names nobody.
   */
  async people(id: string): Promise<ReviewPeople | null> {
    const target = this.target(id)
    if (target.kind === 'change') return this.peopleOfOpenedPull(target)

    const { review, meta } = this.loaded(id)
    let author = meta?.owner?.author ?? null
    let description = review.change.description ?? ''
    const api = author ? null : this.apiFor(target)
    if (api) {
      const said = await pullAuthorship(target, api)
      author = said.author
      description = description || said.description
    }
    return this.peopleNamedBy(target, { author, description })
  }

  /** Who the pull request a finished change opened is from. Null when it opened none, or its host cannot be asked from here. */
  private async peopleOfOpenedPull(change: ChangeTarget): Promise<ReviewPeople | null> {
    const opened = this.pullOfChange(change)
    if (!opened) return null

    const api = this.apiFor(opened.pull)
    if (!api) return null

    const authorship = await this.authorshipOfOpenedPull(opened.pull, api)
    return this.peopleNamedBy(opened.pull, authorship)
  }

  /** The people a pull request's authorship names, with their profiles where this host looks people up. */
  private async peopleNamedBy(target: PullTarget, authorship: PullAuthorship): Promise<ReviewPeople> {
    if (this.options.peopleOf) return this.options.peopleOf(target, authorship)

    return { author: authorship.author ? { name: authorship.author } : null }
  }

  /** What the host of a finished change's pull request says of who wrote it. An answer is kept; a failed ask is made again. */
  private authorshipOfOpenedPull(pull: PullTarget, api: HostApi): Promise<PullAuthorship> {
    const id = reviewIdOf(pull)
    const kept = this.openedPullAuthorship.get(id)
    if (kept) return kept

    const asked = pullAuthorship(pull, api).catch((error: unknown) => {
      this.openedPullAuthorship.delete(id)
      throw error
    })
    this.openedPullAuthorship.set(id, asked)
    return asked
  }

  /** The code hosts the home names besides GitHub, so a pull request page on one opens as its review. None without a code host file. */
  codeHosts(): NamedCodeHost[] {
    return this.options.namedHosts?.() ?? []
  }

  /** Where a pull request's reads and verdicts go: shared GitHub REST client (or gh) for GitHub, else its code host's API. */
  private apiFor(target: PullTarget): HostApi | null {
    if (target.host) return this.options.apiOf?.(target) ?? null
    return this.options.githubClient?.api ?? this.options.githubApi ?? (this.options.gh ? githubApi(this.options.gh) : null)
  }

  /** The user's words checked for grammar once, by their exact texts. Null on a host that asks no models. */
  private grammarOf(texts: GrammarTexts): Promise<GrammarResult> | null {
    const ask = this.options.grammar
    if (!ask) return null
    const key = JSON.stringify(texts)
    let found = this.grammared.get(key)
    if (!found) {
      found = checkGrammar(texts, ask)
      this.grammared.set(key, found)
      if (this.grammared.size > 50) this.grammared.delete(this.grammared.keys().next().value!)
    }
    return found
  }

  /** The lines a pull request's code host shows in its diff at a commit, read once; null when it could not be read. */
  private commentableOf(target: PullTarget, { base, head }: Review['change']): Promise<Commentable | null> {
    const api = this.apiFor(target)
    if (!api) return Promise.resolve(null)
    const key = `${reviewIdOf(target)}@${base}..${head}`
    let found = this.shownDiffs.get(key)
    if (!found) {
      found = readCommentable(api, target).catch(() => null)
      this.shownDiffs.set(key, found)
      // A read that failed is tried again next time.
      void found.then((read) => (read ? undefined : this.shownDiffs.delete(key)))
      if (this.shownDiffs.size > 20) this.shownDiffs.delete(this.shownDiffs.keys().next().value!)
    }
    return found
  }

  /**
   * Where each comment goes on the pull request's code host (`placement.ts`): on a line its own diff shows, so the host
   * never refuses the review for one comment and none is left in the review's words when it is about a line of the
   * change. An agent on the mid tier places those not written on such a line, with their words tidied, once for the same
   * comments at the same commit; the rule places what it does not. With the host's diff unread, comments go as written.
   */
  private async placedComments(target: PullTarget, review: Review, comments: readonly Note[], files: readonly ReviewFileContents[], loose: ReadonlySet<string>, commentable: Commentable | null): Promise<{ placed?: Map<string, PlacedComment>; said: string[] }> {
    if (!comments.length) return { said: [] }
    const where = target.host ?? 'GitHub'
    if (!commentable) return { said: [`${where}'s diff of the pull request could not be read, so comments go as they were written: on their lines, or in the review's words.`] }
    const needing = toPlace(review, comments, commentable, loose)
    let agent = new Map<string, { place: PlacedComment['place']; body: string }>()
    if (needing.length && this.options.placement) {
      const key = JSON.stringify([reviewIdOf(target), review.change.base, review.change.head, needing.map((note) => [note.id, note.text, note.step, note.target])])
      let placing = this.placings.get(key)
      if (!placing) {
        const byId = new Map(files.map((file) => [file.fileId, file]))
        const read: ReadSide = (fileId, side) => (side === 'added' ? byId.get(fileId)?.head : byId.get(fileId)?.base) ?? null
        placing = agentPlaces({ ask: this.options.placement, review, notes: needing, commentable, read })
        this.placings.set(key, placing)
        if (this.placings.size > 50) this.placings.delete(this.placings.keys().next().value!)
      }
      agent = await placing
    }
    const placed = placeComments({ review, notes: comments, commentable, detached: loose, agent })
    return { placed, said: placementWords(where, comments.length, [...placed.values()]) }
  }

  /**
   * A comment the user just kept, placed on the exact line it is about with its words tidied (the user, 2026-12-04: "when
   * i add comments, the agent needs to refactor, and add this as a line comment, in the right place i am talking about").
   * On a pull request only on a line its code host's diff shows, so it posts there; on a finished change on a line of its
   * parts. Null when no agent could place it: the comment then stays as written, and publishing places it by rule.
   */
  async placeComment(id: string, note: Note): Promise<{ target: Extract<NoteTarget, { kind: 'lines' }>; text: string } | null> {
    if (note.intent !== 'comment' || !this.options.placement) return null
    const target = this.target(id)
    const loaded = this.loaded(id)
    const review = this.shown(target, loaded)
    const commentable = target.kind === 'pull' ? await this.commentableOf(target, review.change) : partLines(review)
    if (!commentable?.size) return null

    const byId = new Map(loaded.files.map((file) => [file.fileId, file]))
    const read: ReadSide = (fileId, side) => (side === 'added' ? byId.get(fileId)?.head : byId.get(fileId)?.base) ?? null
    const placed = (await agentPlaces({ ask: this.options.placement, review, notes: [note], commentable, read })).get(note.id)
    if (!placed) return null

    const { path, side: hostSide, line, start_line: start } = placed.place
    const fileId = review.files.find((file) => file.path === path)?.id ?? path
    const side = hostSide === 'RIGHT' ? 'added' : 'deleted'
    const text = read(fileId, side)
    if (text == null) return null
    const startLine = start ?? line
    return { target: { kind: 'lines', fileId, side, startLine, endLine: line, hash: hashLines(text, startLine, line) }, text: placed.body }
  }

  /**
   * A pull request review with its words' grammar fixed where only grammar changed, what the confirmation says of it,
   * and the corrections it did not make, which the window shows apart for the user to take in (as pi-coder asks for each).
   */
  private async fixedPost(post: PullReviewPost): Promise<{ post: PullReviewPost; said: string[]; suggested: { original: string; suggestion: string }[] }> {
    const result = await this.grammarOf({ ...(post.body ? { body: post.body } : {}), comments: post.comments.map((comment) => comment.body) })
    if (!result) return { post, said: [], suggested: [] }
    if (result.kind === 'unchecked') return { post, said: grammarLines(result), suggested: [] }
    const { body, comments } = result.texts
    const fixed = { ...post, ...(body !== undefined ? { body } : {}), comments: post.comments.map((comment, index) => ({ ...comment, body: comments[index]! })) }
    return { post: fixed, said: grammarLines(result, { suggestions: false }), suggested: result.suggested }
  }

  /** Read the remote patch once. Placement and grammar work only on authored feedback, not suggested text. */
  private async feedbackPost(target: PullTarget, review: Review, feedback: NonNullable<Planned['feedback']>, files: readonly ReviewFileContents[], loose: ReadonlySet<string>, event: PullVerdict, summary: string) {
    const { notes, suggestions } = feedback
    const comments = postedComments(notes)
    const diff = comments.length || suggestions.length ? await this.commentableOf(target, review.change) : null
    const placing = await this.placedComments(target, review, comments, files, loose, diff)
    const written = pullReviewPost(review, notes, event, summary, loose, placing.placed)
    const fixed = await this.fixedPost(written)
    return { post: withSuggestions(fixed.post, suggestions, diff), checked: [...placing.said, ...fixed.said], suggested: fixed.suggested }
  }

  /** The words a pull request gets before it is closed, with their grammar fixed in the same way. */
  private async fixedComment(comment: string | null): Promise<{ comment: string | null; said: string[] }> {
    const result = comment ? await this.grammarOf({ body: comment, comments: [] }) : null
    if (!result) return { comment, said: [] }
    return { comment: result.kind === 'checked' ? (result.texts.body ?? comment) : comment, said: grammarLines(result) }
  }

  /**
   * What a verdict will do, built from the review and the notes in the home, with the token that lets it go.
   * Nothing is sent here. `head` is the commit of the review on the user's screen: when the host holds a review of
   * another commit, prepared again since, it is refused, so nobody answers one review with what another would do.
   * `exact` holds it to that commit alone, as `planned` says.
   */
  async preview(id: string, verdict: Verdict, summary: string, head?: string, exact = false, suggestionIds?: readonly string[]): Promise<VerdictPreview> {
    const planned = await this.planned(id, verdict, summary, head, exact, undefined, suggestionIds)
    await this.verifyVerdictRange(id, planned)
    const pin = planned.merge?.head ?? planned.plan?.head ?? planned.review?.change.head
    if (verdict === 'approve-merge' && pin) this.mergePreviews.set(reviewIdOf(this.target(id)), { confirm: planned.preview.confirm, head: pin, keepEditsOn: planned.preview.keepEditsOn, unreviewed: !planned.review })
    return planned.preview
  }

  /** Check the live comparison once per press, after slow grammar/placement and before dispatch. */
  private async verifyVerdictRange(id: string, { review, feedback, preview }: Planned) {
    if (!review || !feedback) return
    const target = this.target(id)
    const approval = target.kind === 'pull' && (preview.verdict === 'approve' || preview.verdict === 'approve-merge')
    if (!approval && !feedback.suggestions.length) return
    const source = this.options.sources[target.kind]
    const { base, head } = review.change
    const current = await source.head(target)
    if (current !== head || !source.start || await source.start(target, head, feedback.baseBranch) !== base ||
      this.controller.signal.aborted || this.closedOn(target) || this.preparing(id) ||
      (target.kind === 'change' && (this.isClosed(target) || this.isBackAtWork(target)))) {
      throw new Unavailable('The comparison changed. Review the latest change before sending this verdict.')
    }
    this.verifySuggestionRevision(target, head, feedback)
  }

  private verifySuggestionRevision(target: ReviewTarget, head: string, feedback: Planned['feedback']) {
    if (feedback?.suggestions.length && (!feedback.revision || this.options.assessments?.suggestionRevision(target, head) !== feedback.revision)) {
      throw new Unavailable('The suggested comments changed. Reopen the review and check the selection again.')
    }
  }

  /**
   * The preview, and the review, card and pull request it was built from, so a verdict does exactly what was shown.
   * `exact`, as a review's own agent asks it, holds the verdict to `head`, the full commit its review was built from: a
   * merge goes only at that very commit, read fresh where it lives, and one that moved, has no review, or cannot be held
   * to that commit is refused before anything is sent.
   */
  private async planned(id: string, verdict: Verdict, summary: string, head?: string, exact = false, preparedOverride?: Prepared, suggestionIds: readonly string[] = []): Promise<Planned> {
    const target = this.target(id)
    if (suggestionIds.length && (verdict === 'discard' || verdict === 'discard-branch' || (target.kind === 'change' && verdict !== 'request-changes'))) {
      throw new Unavailable('This action sends no suggestions. Choose a feedback action instead.')
    }
    if (exact && (head == null || !FULL_COMMIT.test(head))) throw new Unavailable('Nothing was done: an exact verdict names the full commit its review was built from.')
    if (verdict === 'approve-merge' && !this.opened.has(id) && !this.options.store.latest(target)) {
      if (suggestionIds.length) throw new Unavailable('A suggestion requires a prepared review.')
      if (exact) throw new Unavailable('Nothing was merged: there is no review of it here to hold its merge to.')
      return this.unreviewedMerge(id, target, head)
    }
    const loaded = preparedOverride ?? this.loaded(id)
    const { files, review: prepared, meta } = loaded
    const review = this.shown(target, loaded)
    const at = review.change.head
    if (exact && at !== head) throw new Unavailable(`Nothing was done: this review was built at ${at.slice(0, 7)}, not at ${head!.slice(0, 7)}. Look at the review again.`)
    if (suggestionIds.length && head !== at) throw new Unavailable('Suggested comments need the full reviewed commit. Reopen the review.')
    // Bind the selection even when a user-authored comment would produce identical words.
    const revision = suggestionIds.length ? this.options.assessments?.suggestionRevision(target, at) : null
    const assessment = revision ? this.options.assessments?.read(target, at, review.change.base) ?? null : null
    const selected = suggestionIds.length ? [review.snapshot, assessment?.summary.at, [...suggestionIds]] : []
    const token = (...shown: unknown[]) => sha256(JSON.stringify([target.kind, id, verdict, review.change.base, at, ...(exact ? ['exact'] : []), ...selected, ...shown]))
    const landing = this.landingOf(target)
    if (landing?.state === 'merged') return { review, card: null, done: mergedWords(landing), preview: { verdict, lines: [mergedWords(landing)], confirm: token('merged', landing.sha ?? null) } }
    if (verdict === 'approve' || verdict === 'approve-merge') {
      if (landing?.state === 'refreshing') throw new Unavailable('An update is already under way. Review its new commit and approve it separately when checks finish.')
      if (this.mergeQueue?.has(reviewIdOf(target))) throw new Unavailable('This change is already queued to merge in the background.')
      if (target.kind === 'change') {
        const source = this.options.sources.change
        requireReviewedHead('its branch', at, await source.head(target))
        const gap = await this.options.candidateGap?.(target, at)
        if (gap) throw new Unavailable(gap)
        if (source.start) {
          const base = await source.start(target, at)
          if (!base || base === at || base !== review.change.base || await source.empty?.(target, base, at)) {
            throw new Unavailable('This review is not a current pending comparison. Refresh the review before approving it.')
          }
        }
      }
      const status = this.status(id)
      if (status.carried || status.historical || status.stale) throw new Unavailable('The review no longer covers the current comparison. Review the latest commit before approving it.')
    }
    // A discard is a no to the change wherever it is now, so a moved head is no refusal there either. What it deletes is in its token.
    const no = verdict === 'discard' || verdict === 'discard-branch'
    if (head != null && !at.startsWith(head) && !no) throw new Unavailable(`This review is for commit ${head.slice(0, 7)}; the change has moved to ${at.slice(0, 7)}. Rebuild the review and look again.`)
    const saved = this.options.store.notes(target)
    const notes = foldNotes(saved.entries)
    const suggestions = suggestionIds.length ? selectedSuggestions(suggestionIds, pendingSuggestions(
      assessment, review, files, this.status(id), saved.sentSuggestions,
    )) : []
    const feedback = { notes, suggestions, revision, baseBranch: meta?.code?.base }
    const byId = new Map(files.map((file) => [file.fileId, file]))
    const loose = new Set(detachedNotes(notes, (fileId, side) => (side === 'added' ? byId.get(fileId)?.head : byId.get(fileId)?.base) ?? null))

    if (target.kind === 'pull') {
      const name = `${target.owner}/${target.repo}#${target.number}`
      const where = target.host ?? 'GitHub'
      const how = target.host ? 'through its API command' : 'through gh'
      // Only the user's own pull request is merged or closed from here, as its review recorded it. A review from before that reads as someone else's.
      if ((verdict === 'approve-merge' || no) && !meta?.owner?.mine) throw new Unavailable(`${name} is not yours, so merging or closing it is left to its author. Approve it or comment on it.`)
      if (no) {
        const { comment, said: checked } = await this.fixedComment(closingComment(summary))
        const closing = [`Close ${name} on ${where} without merging it, as you${target.host ? `, ${how}` : ''}.`, ...(comment ? ['Your words go on it as a comment first.', ...checked] : [])]
        const pull = { owner: target.owner, repo: target.repo, number: target.number, ...(target.host ? { host: target.host } : {}), named: name }
        // Closed already, by this yes from another window or on GitHub: there is no second comment and no second delete.
        if (this.options.store.landedAt(target)) throw new Unavailable(`${name} is closed already, so there is nothing left to close.`)
        if (verdict === 'discard') {
          const discard: Discard = { pull, comment }
          return { review, card: null, discard, preview: { verdict, lines: [...closing, 'Its branch stays.'], confirm: token('discard', comment) } }
        }
        if (target.host && !this.options.hostWays?.(target)) throw new Unavailable(`${target.host} gives Hobkin no way to delete a branch there, so Remove closes the pull request and keeps the branch.`)
        // The branch as its host has it now, commit and all: one that gains a commit after this is not the one shown.
        const branch = await this.pullHead(target)
        const lines = target.host
          ? [...closing, `Then delete its branch ${branch.ref} on ${target.host}, with git, as you, only if it is still at ${branch.sha.slice(0, 7)}: a commit pushed since keeps it.`, 'Its commits stay on the closed pull request.']
          : [
              ...closing,
              `Then delete its branch ${branch.ref} on GitHub, in ${target.owner}/${target.repo}, as you, only if it is still at ${branch.sha.slice(0, 7)}: a commit pushed since keeps it.`,
              'Its commits stay on the closed pull request, and GitHub can restore the branch from there.',
            ]
        const discard: Discard = { pull, comment, branch }
        return { review, card: null, discard, preview: { verdict, lines, confirm: token('discard-branch', comment, branch) } }
      }
      const lineComments = (post: PullReviewPost) => (post.comments.length ? `with ${post.comments.length === 1 ? 'one comment' : `${post.comments.length} comments`} on lines` : 'with no comments on lines')
      const pinned = `At commit ${at.slice(0, 7)}, the one this review was built from. GitHub refuses if the pull request has moved since.`
      // A named host merges on a comment, which nothing holds to one commit, so an exact merge is never asked there.
      if (verdict === 'approve-merge' && target.host && exact) throw new Unavailable(`Nothing was merged: ${target.host} merges on a comment, which cannot hold its merge to ${at.slice(0, 7)}. Merge it from the review screen.`)
      if (verdict === 'approve-merge' && target.host) return this.hostMergePlan({ target, name, review, feedback, files, summary, loose, at, token })
      if (verdict === 'approve-merge') {
        const { mine, viewerKnown, method, base, head: now, ref, defaultBranch } = await this.pullFacts(target)
        if (!viewerKnown) throw new Unavailable('GitHub did not confirm both the signed-in user and the pull request author, so Hobkin will not attempt an approval or merge.')
        await this.layersUnder(target, { base, head: ref, defaultBranch })
        requireReviewedHead(name, at, now)
        // GitHub lets nobody approve their own pull request: what the user wrote still goes, as a comment, and then it merges.
        const { post, checked, suggested } = await this.feedbackPost(target, review, feedback, files, loose, mine ? 'comment' : 'approve', summary)
        const says = !mine || !saysNothing(post)
        const lines = mine
          ? [
              'GitHub does not let you approve your own pull request, so this merges it without an approval.',
              ...(says ? [`Comment on ${name} on GitHub first, as you, through gh, ${lineComments(post)}.`, ...checked] : []),
              `Merge ${name} into ${base} ${MERGE_WORDS[method]}, as you, through gh.`,
              pinned,
            ]
          : [`Approve ${name} on GitHub, as you, through gh, ${lineComments(post)}.`, ...checked, `Then merge it into ${base} ${MERGE_WORDS[method]}.`, pinned]
        const merge: Merge = { post: says ? post : null, method, base, mine, head: at, ...(ref ? { branch: ref } : {}) }
        // What would hold the merge back on GitHub is said at this first press, not after the yes.
        const { lines: advice, fixable } = await this.mergeAdvice(target, merge)
        if (fixable) merge.needsFix = fixable
        const queueLine = this.mergeQueue && !fixable ? ['Runs in the background merge queue and spawns a conflict-fix agent if needed.'] : []
        return { review, feedback, card: null, merge, preview: { verdict, lines: [...lines, ...advice, ...queueLine], ...(says ? { post, ...(suggested.length ? { suggested } : {}) } : {}), confirm: token(merge) } }
      }
      // GitHub would refuse it, so it is refused here, before anything is sent.
      const approval = verdict === 'approve' && this.apiFor(target) ? await this.pullFacts(target) : null
      if (approval) requireReviewedHead(name, at, approval.head)
      if (approval && !target.host && !approval.viewerKnown && meta?.owner?.mine) {
        throw new Unavailable('GitHub did not confirm both the signed-in user and the pull request author, so Hobkin will not attempt a self-approval.')
      }
      if (approval?.mine) {
        if (target.host) throw new Unavailable(`On ${target.host} your own approval counts for nothing. Approve and merge asks ${target.host} to merge it, or leave a comment.`)
        throw new Unavailable('GitHub does not let you approve your own pull request. Merge merges it without an approval, or leave a comment.')
      }
      const { post, checked, suggested } = await this.feedbackPost(target, review, feedback, files, loose, verdict, summary)
      if (verdict === 'comment' && saysNothing(post)) throw new Unavailable('There is nothing to post: write a comment first.')
      if (verdict === 'request-changes' && !post.body) throw new Unavailable('A request for changes needs your words: write what should change first.')
      const words = { comment: 'Comment on', approve: 'Approve', 'request-changes': 'Ask for changes on' }[verdict]
      const lines = [`${words} ${name} on ${where}, as you, ${how}.`, `At commit ${at.slice(0, 7)}, the one this review was built from.`, `${lineComments(post).replace(/^w/, 'W')}.`, ...checked]
      // As with a merge, a retarget needs a new yes even if both branches share the same merge base.
      return { review, feedback, card: null, preview: { verdict, lines, post, ...(suggested.length ? { suggested } : {}), confirm: approval ? token(post, approval.base) : token(post) } }
    }

    const card = this.options.card(target.slug, target.item)
    if (no) {
      const pr = card?.pr ?? null
      const place = pr ? pullOfAddress(pr) : null
      if (pr && !place) throw new Unavailable(`Its pull request is not one this host can close: ${pr}. Close it on GitHub, then remove the change.`)
      // With no finished card, a decline applies only to work still under way. Otherwise only remove the review.
      const refreshing = landing?.state === 'refreshing'
      const declines = card != null || refreshing || this.ownWorkOf(target)?.at === 'working'
      // Hobkin says what deleting the branch takes, and refuses there, before anything is done, when it is not one to delete.
      const deletes = verdict === 'discard-branch' ? await this.branchPlan(target) : null
      const lines = [
        declines ? 'Say no to this change. Hobkin does not work on it again, and learns from the no.' : 'Hobkin is done with this change already, so it only leaves this list.',
        ...(declines && refreshing ? ['The update is not approval to merge.'] : []),
        ...(pr ? [`Close its pull request on GitHub without merging it, as you: ${pr}`] : []),
        ...(deletes ? deletionLines(deletes) : ['Its branch stays.']),
      ]
      const discard: Discard = { pull: pr && place ? { ...place, named: pr } : null, comment: null, declines, ...(deletes ? { deletes } : {}) }
      return { review, card, discard, preview: { verdict, lines, confirm: deletes ? token('discard-branch', pr, declines, deletes) : token('discard', pr, declines) } }
    }
    if (!card) throw new Unavailable('Hobkin no longer lists this change as finished.')
    if (verdict === 'comment') throw new Unavailable('A finished change has nobody to comment to. Approve it, approve and merge it, or ask for changes.')
    if (verdict === 'approve') {
      const publication = await this.publication(target.slug, card, prepared, meta?.producerVersion)
      const { plan, pull } = publication
      const lines = [
        `Push ${plan.branch} at ${pull.head.slice(0, 7)} to ${plan.repo} on GitHub, as you.`,
        `Open a pull request from it into ${plan.base}, titled "${pull.title}".`,
        `Its description: ${pull.body}`,
        'Nothing is merged.',
      ]
      return { review, card, publication, preview: { verdict, lines, confirm: token(plan, pull) } }
    }
    if (verdict === 'approve-merge' && this.options.merging) {
      let plan: MergePlan
      try {
        plan = await this.options.merging(target, { reviewed: at, current: at, pr: card.pr != null })
      } catch (error) {
        throw new Unavailable(messageOf(error))
      }
      this.checkLanding(id, at, plan)
      return { review, card, plan, preview: { verdict, lines: landingLines(plan, card.pr, this.status(id).carried, Boolean(this.mergeQueue)), ...(plan.keepEdits ? { keepEditsOn: plan.keepEdits.branch } : {}), confirm: token(plan, card.branch, card.pr) } }
    }
    if (verdict === 'approve-merge') {
      if (card.landing === 'refreshMerge' && !this.mergeQueue) throw new Unavailable('The branch needs an update. Rebase it, run checks, then review and approve the new commit.')
      const lines = card.landing === 'refreshMerge'
        ? ['It conflicts with or is behind its base branch. Queue in the background: spawn an agent to resolve conflicts, run checks, and finish merging.', reviewedAt(at, this.status(id).carried)]
        : [card.yes, ...(this.mergeQueue ? ['Runs in the background merge queue and spawns a conflict-fix agent if needed.'] : []), `${reviewedAt(at, this.status(id).carried)} A branch that moved since is refused.`]
      return { review, card, preview: { verdict, lines, confirm: token(card.landing, card.branch, card.pr) } }
    }
    const note = askForChanges(review, notes, summary, suggestions)
    if (!note) throw new Unavailable('There is nothing to talk over yet. Write a comment, or a question to discuss with D.')
    return { review, card, feedback, preview: { verdict, lines: ["Hobkin's agent goes back to this change with your notes:"], note, confirm: token(note) } }
  }

  private rememberMerge(id: string, merge: PullMerge) {
    const previous = this.merges.get(id)
    this.merges.set(id, merge)
    if (!sameMerge(previous, merge)) this.notify()
  }

  /** Surface Git's latest conflict in the open review, even if the Work survey still says clean. */
  private checkLanding(id: string, at: string, plan: MergePlan) {
    requireReviewedHead('its branch', at, plan.head)
    if (plan.route === 'refreshMerge' || plan.merges === 'conflicts') {
      this.rememberMerge(id, { at: new Date(this.now()).toISOString(), head: at, base: plan.into, state: 'conflicts', ci: null })
      if (!this.mergeQueue) throw new Unavailable(`It conflicts with ${plan.into}. Rebase and resolve the conflict, run checks, then review and approve the new commit. Nothing was merged.`)
      return
    }
    if (this.merges.delete(id)) this.notify()
  }

  private async unreviewedMerge(id: string, target: ReviewTarget, head?: string): Promise<Planned> {
    const token = (...value: unknown[]) => sha256(JSON.stringify([target.kind, id, 'approve-merge', 'unreviewed', ...value]))
    const line = 'Skip the queued or running native AI review; verify required checks before merging.'
    if (target.kind === 'change') {
      const card = this.options.card(target.slug, target.item)
      if (!card) throw new Unavailable('Hobkin no longer lists this change as finished.')
      const current = await this.options.sources.change.head(target)
      if (!current || (head && head !== current) || !this.options.merging) throw new Unavailable('The exact head of this change is not available.')
      const gap = await this.options.candidateGap?.(target, current)
      if (gap) throw new Unavailable(gap)
      const plan = await this.options.merging(target, { reviewed: current, current, pr: card.pr != null })
      this.checkLanding(id, current, plan)
      return { review: null, card, plan, preview: { verdict: 'approve-merge', lines: [line, ...landingLines(plan, card.pr, this.status(id).carried, Boolean(this.mergeQueue))], ...(plan.keepEdits ? { keepEditsOn: plan.keepEdits.branch } : {}), confirm: token(plan, card.branch, card.pr) } }
    }
    if (target.host) throw new Unavailable('Without a review, this code host cannot verify whether the pull request is yours.')
    const facts = await this.pullFacts(target)
    if (!facts.mine || !facts.head || (head && head !== facts.head)) throw new Unavailable('GitHub did not confirm that the pull request is yours at the shown head.')
    await this.layersUnder(target, { base: facts.base, head: facts.ref, defaultBranch: facts.defaultBranch })
    const merge: Merge = { post: null, method: facts.method, base: facts.base, mine: true, head: facts.head, ...(facts.ref ? { branch: facts.ref } : {}) }
    const { lines: advice, fixable } = await this.mergeAdvice(target, merge)
    if (fixable) merge.needsFix = fixable
    return { review: null, card: null, merge, preview: { verdict: 'approve-merge', lines: [line, `Merge ${target.owner}/${target.repo}#${target.number} into ${facts.base} at commit ${facts.head.slice(0, 7)}.`, 'If it is a draft, mark it ready first.', ...advice], confirm: token(merge) } }
  }

  /**
   * What holds an explicit merge of a pull request on GitHub back, read now with one `gh pr view` and the same checks the
   * yes makes: the code host's own reason, as conflicts or required checks that have not passed, in `held`. What Hobkin
   * could not read of it holds nothing back: `unread` says what, and GitHub, which enforces its own rules, decides then.
   * A draft is made ready at the yes and checked then, so before that `draft` says so and nothing is checked.
   */
  private async mergeHold(gh: GhCall, target: PullTarget, merge: Pick<Merge, 'head' | 'base'>): Promise<{ held: string | null; fixable: string | null; unread: string | null; draft: boolean }> {
    const address = `https://github.com/${target.owner}/${target.repo}/pull/${target.number}`
    const read = async (args: string[]) => {
      const result = await gh(args)
      if (result.kind === 'done') return result.stdout
      throw Object.assign(new Unavailable('GitHub required checks cannot be verified.'), result)
    }
    const view = await read(['pr', 'view', address, '--json', PULL_VIEW_FIELDS]).then((text) => JSON.parse(text)).catch(() => null)
    if (!view) return { held: null, fixable: null, unread: 'its checks', draft: false }
    const observed = mergeOfView(view, new Date(this.now()).toISOString())
    this.rememberMerge(reviewIdOf(target), observed)
    if (observed.head !== merge.head) return { held: 'The pull request moved. Review its new commit before approving it.', fixable: null, unread: null, draft: false }
    if (view.baseRefName !== merge.base) return { held: 'The confirmed base branch has changed.', fixable: null, unread: null, draft: false }
    if (observed.state === 'behind' || observed.state === 'conflicts') {
      const why = observed.state === 'behind' ? 'is behind its base branch' : 'conflicts with its base branch'
      if (this.mergeQueue) return { held: null, fixable: `The pull request ${why} (${merge.base}).`, unread: null, draft: false }
      return { held: `The pull request ${why}. Rebase and run checks, then review and approve the updated commit.`, fixable: null, unread: null, draft: false }
    }
    if (view.isDraft === true) return { held: null, fixable: null, unread: null, draft: true }
    const said = await explicitPullHolds({ gh: read, address, head: merge.head, view })
    const unread = said ? (UNREAD.exec(said)?.[1] ?? null) : null
    return { held: said && !unread ? said : null, fixable: null, unread, draft: false }
  }

  /** At the first press of approve and merge on GitHub: refused with the code host's reason, or what Hobkin could not read of it as advice. */
  private async mergeAdvice(target: PullTarget, merge: Pick<Merge, 'head' | 'base'>): Promise<{ lines: string[]; fixable: string | null }> {
    if (!this.options.gh) return { lines: [], fixable: null }
    const { held, fixable, unread } = await this.mergeHold(this.options.gh, target, merge)
    if (held) throw new Unavailable(held)
    if (fixable) return { lines: [`${fixable} Queue in the background: spawn an agent to resolve conflicts, run checks, push the fix, and merge into ${merge.base}.`], fixable }
    return { lines: unread ? [`Hobkin could not read ${unread}, so GitHub's own rules decide the merge.`] : [], fixable: null }
  }

  /**
   * Approve and merge on the user's own pull request on a named host, the way that host merges: the review goes first,
   * as a comment on a pull request the user opened (their own approval counts for nothing there) and as an approval on
   * one an agent opened because they asked, then the comment that asks the host to merge it, at the commit shown.
   * Refused, before anything is sent, for a draft, a conflict, one no longer open, a layer of a stack over open pull
   * requests, or a host with no merge entry. What landed on it since the review is said before the merge is asked.
   */
  private async hostMergePlan({ target, name, review, feedback, files, summary, loose, at, token }: {
    target: PullTarget
    name: string
    review: Review
    feedback: NonNullable<Planned['feedback']>
    files: readonly ReviewFileContents[]
    summary: string
    loose: ReadonlySet<string>
    at: string
    token: (...shown: unknown[]) => string
  }): Promise<Planned> {
    const host = target.host!
    const ways = this.options.hostWays?.(target)
    const api = this.apiFor(target)
    if (!ways?.merge || !api) throw new Unavailable(`Hobkin may not merge on ${host}, as its code host file says.`)
    if (!ways.mergeBy) throw new Unavailable(`${host} has no merge entry in the code host file, so Hobkin does not know how to ask it to merge. Name its merge comment there.`)
    const read = async <Value>(path: string) => JSON.parse(await api({ path })) as Value
    const repo = `repos/${target.owner}/${target.repo}`
    type Pull = {
      state?: string
      draft?: boolean
      mergeable?: boolean | null
      mergeable_state?: string
      head?: { sha?: string; ref?: string }
      base?: { ref?: string }
      user?: { login?: string }
    }
    type Settings = { default_branch?: string }
    let facts: [Pull, Settings]
    try {
      // The default branch says where a stack ends. One that cannot be read leaves its layers unread, as on GitHub.
      facts = await Promise.all([read<Pull>(`${repo}/pulls/${target.number}`), read<Settings>(repo).catch((): Settings => ({}))])
    } catch (error) {
      throw new Unavailable(messageOf(error))
    }
    const [pull, settings] = facts
    if (pull.state !== 'open') throw new Unavailable(`${name} is not open on ${host}, so there is nothing to merge.`)
    if (pull.draft) throw new Unavailable(`${name} is a draft on ${host}: mark it ready for review first.`)
    const observed = mergeOfPull(pull, null, new Date(this.now()).toISOString())
    this.rememberMerge(reviewIdOf(target), observed)
    let needsFix: string | undefined
    if (observed.state === 'conflicts' || observed.state === 'behind') {
      const why = `${name} ${observed.state === 'conflicts' ? 'has conflicts' : 'is behind'} on ${host}.`
      if (!this.mergeQueue) throw new Unavailable(`${why} Rebase and run checks, then review and approve the updated commit.`)
      needsFix = why
    }
    const current = pull.head?.sha
    if (!current) throw new Unavailable(`${host} did not say which commit ${name} is at, so its merge is not asked.`)

    const into = pull.base?.ref ?? null
    if (into) await this.layersUnder(target, { base: into, head: pull.head?.ref ?? null, defaultBranch: settings.default_branch ?? null })
    requireReviewedHead(name, at, current)

    const opened = Boolean(pull.user?.login && ways.emails.includes(pull.user.login.toLowerCase()))
    const { post, checked, suggested } = await this.feedbackPost(target, review, feedback, files, loose, opened ? 'comment' : 'approve', summary)
    const says = !opened || !saysNothing(post)
    const lineComments = post.comments.length ? `with ${post.comments.length === 1 ? 'one comment' : `${post.comments.length} comments`} on lines` : 'with no comments on lines'
    const { comment, after } = ways.mergeBy
    const lines = [
      ...(opened
        ? [`On ${host} your own approval counts for nothing, so nothing is approved.`, ...(says ? [`Comment on ${name} on ${host} first, as you, through its API command, ${lineComments}.`, ...checked] : [])]
        : [`Approve ${name} on ${host}, as you, through its API command, ${lineComments}.`, ...checked]),
      ...(needsFix ? [`${needsFix} Queue in the background: spawn an agent to resolve conflicts and run checks first.`] : []),
      `Then post "${comment}" on it, which asks ${host} to merge it.`,
      ...(after ? [after] : []),
      // Not the branch it merges into: a stacked pull request's base is the one below it.
      `If ${name} moves from ${current.slice(0, 7)} before the request, nothing more is posted. After that, ${host} controls the queue; its merge comment cannot pin a commit.`,
    ]
    const merge: Merge = { asks: ways.mergeBy, post: says ? post : null, method: 'merge', base: into ?? '', mine: opened, head: current, ...(pull.head?.ref ? { branch: pull.head.ref } : {}), ...(needsFix ? { needsFix } : {}) }
    return { review, feedback, card: null, merge, preview: { verdict: 'approve-merge', lines, ...(says ? { post, ...(suggested.length ? { suggested } : {}) } : {}), confirm: token(merge) } }
  }

  /**
   * The branch a pull request comes from, as GitHub has it now, for deleting it once it is closed. Refused, before anything
   * is sent, when it is not one to delete from here: in a fork, in a repository that is gone, the repository's default
   * branch, a protected branch, the branch of another open pull request, or one that open pull requests merge into.
   */
  private async pullHead(target: PullTarget): Promise<PullBranch> {
    const host = this.apiFor(target)
    if (!host) throw new Unavailable(`This host posts nothing to ${target.host ?? 'GitHub'}.`)
    const api = async <Value>(path: string) => JSON.parse(await host({ path })) as Value
    const repo = `repos/${target.owner}/${target.repo}`
    type Pull = { head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null }; base?: { repo?: { full_name?: string } } }
    const read = async <Facts>(reads: Promise<unknown>[]) => {
      try {
        return (await Promise.all(reads)) as Facts
      } catch (error) {
        throw new Unavailable(messageOf(error))
      }
    }
    const [pull, settings] = await read<[Pull, { default_branch?: string; node_id?: string }]>([api(`${repo}/pulls/${target.number}`), api(repo)])
    const home = `${target.owner}/${target.repo}`
    const ref = pull.head?.ref
    const from = pull.head?.repo?.full_name
    const keeps = 'Remove closes the pull request and keeps the branch.'
    if (!ref || !from) throw new Unavailable('The repository its branch lived in is gone, so there is no branch to delete. Remove closes the pull request.')
    if (from.toLowerCase() !== (pull.base?.repo?.full_name ?? home).toLowerCase()) throw new Unavailable(`Its branch ${ref} lives in ${from}, a fork, and is not deleted from here. ${keeps}`)
    if (ref === settings.default_branch) throw new Unavailable(`Its branch is ${ref}, the default branch of ${home}, which is never deleted. ${keeps}`)
    const sha = pull.head?.sha
    // GitHub's delete names the repository by its id; a named host deletes with git, by the commit alone.
    if (!sha || (!target.host && !settings.node_id)) throw new Unavailable(`${target.host ?? 'GitHub'} did not say which commit its branch ${ref} is at, so it is not deleted. ${keeps}`)
    type Listed = { number?: number }[]
    const [branch, heads, bases] = await read<[{ protected?: boolean }, Listed, Listed]>([
      api(`${repo}/branches/${ref.split('/').map(encodeURIComponent).join('/')}`),
      api(`${repo}/pulls?state=open&head=${encodeURIComponent(`${target.owner}:${ref}`)}`),
      api(`${repo}/pulls?state=open&base=${encodeURIComponent(ref)}`),
    ])
    const others = 'Remove closes this pull request and keeps the branch.'
    if (branch.protected) throw new Unavailable(`Its branch ${ref} is protected in ${home}, so it is not deleted from here. ${keeps}`)
    const sharing = heads.find((open) => open.number !== target.number)
    if (sharing) throw new Unavailable(`Its branch ${ref} is also the branch of ${home}#${sharing.number}, which is open, so it is not deleted. ${others}`)
    if (bases.length > 0) {
      const into = bases.length === 1 ? `${home}#${bases[0]!.number}, an open pull request, merges` : `${home}#${bases[0]!.number} and ${bases.length - 1} more open pull requests merge`
      throw new Unavailable(`Its branch ${ref} is what ${into} into, so it is not deleted. ${others}`)
    }
    return { ref, sha, ...(target.host ? {} : { repo: settings.node_id }) }
  }

  /** What Hobkin says deleting a finished change's own branch takes, read and never changed. Its refusal comes back as it is. */
  private async branchPlan(target: ChangeTarget): Promise<BranchPlan> {
    let answer: unknown
    try {
      answer = await this.options.work().workAction('deleteBranch', target.slug, target.item, { look: true })
    } catch (error) {
      throw new Unavailable(messageOf(error))
    }
    const plan = (answer as { plan?: BranchPlan } | null)?.plan
    if (!plan || typeof plan.branch !== 'string') throw new Unavailable('Hobkin did not say what deleting its branch takes, so nothing is deleted.')
    return plan
  }

  /**
   * What GitHub says of a pull request before it is approved or merged: whether the user opened it, the branch it merges
   * into, and how its repository lets it be merged, squashed first, then with a merge commit, then rebased.
   */
  private async pullFacts(target: PullTarget): Promise<{ mine: boolean; viewerKnown: boolean; method: MergeMethod; base: string; head: string | null; ref: string | null; defaultBranch: string | null }> {
    const host = this.apiFor(target)
    if (!host) throw new Unavailable(`This host merges nothing on ${target.host ?? 'GitHub'}.`)
    const api = async <Value>(path: string) => JSON.parse(await host({ path })) as Value
    const repo = `repos/${target.owner}/${target.repo}`
    type Facts = [{ login?: string }, { state?: string; user?: { login?: string }; base?: { ref?: string }; head?: { sha?: string; ref?: string } }, { default_branch?: string; allow_squash_merge?: boolean; allow_merge_commit?: boolean; allow_rebase_merge?: boolean }]
    let facts: Facts
    try {
      // A named host places the author by the user's addresses, and merges its own way: neither its login nor its settings are read.
      facts = (await Promise.all([target.host ? {} : api('user'), api(`${repo}/pulls/${target.number}`), target.host ? {} : api(repo)])) as Facts
    } catch (error) {
      throw new Unavailable(messageOf(error))
    }
    const [viewer, pull, settings] = facts
    if (pull.state && pull.state !== 'open') throw new Unavailable('The pull request is not open. Refresh the review.')
    const method: MergeMethod | null = settings.allow_squash_merge === true ? 'squash' : settings.allow_merge_commit !== false ? 'merge' : settings.allow_rebase_merge !== false ? 'rebase' : null
    // A named host merges its own way, so how GitHub would merge is no question there.
    if (!method && !target.host) throw new Unavailable(`${target.owner}/${target.repo} allows no way to merge a pull request.`)
    // On GitHub the user opened it when gh's login is its author's; elsewhere, when one of their addresses is its author's name.
    const author = pull.user?.login?.trim().toLowerCase() || null
    const viewerLogin = typeof viewer.login === 'string' && viewer.login.trim() ? viewer.login.trim().toLowerCase() : null
    const viewerKnown = target.host ? Boolean(author) : Boolean(viewerLogin && author)
    const mine = target.host
      ? Boolean(author && (this.options.hostWays?.(target)?.emails ?? []).includes(author))
      : Boolean(viewerLogin && author && viewerLogin === author)
    return { mine, viewerKnown, method: method ?? 'merge', base: pull.base?.ref ?? 'its base branch', head: pull.head?.sha ?? null, ref: pull.head?.ref ?? null, defaultBranch: settings.default_branch ?? null }
  }

  /**
   * A layer of a stack merges after the ones under it, on GitHub, which merges them together or refuses, and on a named
   * host alike: a pull request whose base is another open pull request's branch is refused here, naming the layers under
   * it, before anything is sent. A read that fails says nothing, and the host has its own say.
   */
  private async layersUnder(target: PullTarget, { base, head, defaultBranch }: { base: string; head: string | null; defaultBranch: string | null }): Promise<void> {
    const api = this.apiFor(target)
    if (!api || !head || !defaultBranch || base === defaultBranch) return
    let layers
    try {
      layers = await pullLayers(api, { owner: target.owner, repo: target.repo, base, head, defaultBranch })
    } catch (error) {
      this.options.log?.(`Review ${reviewIdOf(target)} could not read the pull requests under it: ${messageOf(error)}`)
      return
    }
    if (layers.below.length) throw new Unavailable(`#${target.number} is layer ${layers.below.length + 1} of ${layers.of}: merge ${layerNames(layers.below)} first.`)
  }

  /**
   * Does a verdict the user confirmed: only when `confirm` is the token of exactly what they were shown, and `head`,
   * when given, the commit of the review they were shown. A pull request gets one GitHub review through gh, and
   * approve and merge merges it too; a finished change gets one of Hobkin's own work actions.
   */
  async verdict(id: string, verdict: Verdict, summary: string, confirm: string, head?: string, exact = false, selection: VerdictSelection = {}): Promise<{ message: string; merging?: boolean }> {
    // One verdict at a time on a review, from however many windows: the same yes again joins the one under way.
    const key = reviewIdOf(this.target(id))
    const choice = { keepEditsOn: selection.keepEditsOn, suggestionIds: [...(selection.suggestionIds ?? [])] }
    const identity = sha256(JSON.stringify([confirm, id, verdict, summary, head, exact, choice]))
    const under = this.deciding.get(key)
    if (under) {
      if (under.identity === identity) return under.done
      throw new Unavailable('Another verdict on this review is under way. Wait for it to end, then look again.')
    }
    if (verdict === 'approve-merge' && this.mergeQueue?.has(key)) {
      return { message: this.status(key).mergeAsked?.message ?? 'Already merging in the background.', merging: true }
    }
    const shown = this.mergePreviews.get(key)
    if (verdict === 'approve-merge' && shown?.confirm === confirm) {
      if (shown.keepEditsOn !== choice.keepEditsOn) throw new Unavailable('Confirm the new branch for your local edits before merging.')
      if (shown.unreviewed && !shown.keepEditsOn) this.skipForMerge(id, shown.head)
      this.mergePreviews.delete(key)
    }
    const done =
      verdict === 'approve-merge' && this.mergeQueue
        ? this.enqueueBackgroundMerge(id, key, summary, confirm, head, exact, choice)
        : this.decide(id, verdict, summary, confirm, head, exact, choice)
    this.deciding.set(key, { identity, done })
    try {
      const said = await done
      this.endAgent(id)
      return said
    } finally {
      this.deciding.delete(key)
    }
  }

  /** Canonical repository key so Work changes and pull requests in the same repo serialize in one FIFO merge queue. */
  private repoKeyOf(target: ReviewTarget): string {
    if (target.kind === 'pull') return `${target.host ?? 'github'}:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}`
    const repo = this.options.projectRepository?.(target.slug)
    return repo ? `github:${repo.toLowerCase()}` : `change:${target.slug}`
  }

  private async enqueueBackgroundMerge(
    id: string,
    key: string,
    summary: string,
    confirm: string,
    head: string | undefined,
    exact: boolean,
    selection: VerdictSelection,
  ): Promise<{ message: string; merging?: boolean }> {
    const target = this.target(id)
    let planned = await this.planned(id, 'approve-merge', summary, head, exact, undefined, selection.suggestionIds)
    if (planned.preview.confirm !== confirm && !exact && !selection.suggestionIds?.length) {
      const unreviewed = await this.unreviewedMerge(id, target, head).catch(() => null)
      if (unreviewed?.preview.confirm === confirm) planned = unreviewed
    }
    if (planned.preview.confirm !== confirm) throw new Unavailable('What would be sent has changed since it was shown. Look at it again before sending.')
    if (planned.preview.keepEditsOn !== selection.keepEditsOn) throw new Unavailable('Confirm the new branch for your local edits before merging.')
    if (planned.done) return { message: planned.done }
    await this.verifyVerdictRange(id, planned)

    const orderedHead = planned.merge?.head ?? planned.plan?.head ?? planned.review!.change.head
    const base = planned.merge?.base ?? planned.plan?.into ?? planned.card?.code?.base ?? planned.review?.change.base ?? 'main'
    const at = new Date(this.now()).toISOString()
    this.skipForMerge(id, orderedHead)

    let notifiedMerge = false
    const queued = this.mergeQueue!.enqueue({
      id: key,
      repoKey: this.repoKeyOf(target),
      at,
      confirm,
      base,
      execute: async () => {
        let activePlanned = planned
        // Re-check local mergeability at dequeue time so a queued item after an earlier merge in the same repo
        // uses the new base tip when clean, or hands off cleanly to the conflict-fix agent if the earlier merge conflicted.
        if (target.kind === 'change' && !planned.card?.pr && this.options.merging) {
          const freshPlan = await this.options.merging(target, { reviewed: orderedHead, current: orderedHead, pr: false })
          if (freshPlan.route === 'refreshMerge' || freshPlan.merges === 'conflicts') {
            throw new FixableMergeError(`It conflicts with ${freshPlan.into}.`)
          }
          if (freshPlan.keepEdits && freshPlan.keepEdits.branch !== planned.plan?.keepEdits?.branch) {
            throw new Unavailable('Local edits now overlap this merge. Confirm keeping edits on a new branch before merging.')
          }
          activePlanned = { ...planned, plan: freshPlan }
        }
        const result = await this.dispatchVerdict(id, target, activePlanned, { background: true })
        notifiedMerge = result.waiting == null
        if (activePlanned.review) this.answered(target, activePlanned.review.change.head)
        return result
      },
      fixFacts: () => this.mergeFixFactsOf(id, target, planned, base, orderedHead),
      afterFix: (hobkinId, end) => this.verifyAfterFix(id, target, planned, base, hobkinId, end),
      onUpdate: (asked) => {
        this.options.store.saveMergeAsked(target, asked)
        this.changedAt.set(key, this.now())
        this.notify()
      },
      onMerged: async () => {
        this.options.store.saveMergeAsked(target, null)
        this.options.store.saveLanded(target, new Date(this.now()).toISOString())
        if (planned.review) this.answered(target, planned.review.change.head)
        if (!notifiedMerge) {
          this.merged(key)
          await this.options.onNoticeMerged?.(key)
        }
        if (this.closedOn(target)) this.retire(key, target)
        this.notify()
      },
      onWaiting: (waiting) => {
        this.options.store.saveMergeAsked(target, { at, state: 'waiting', message: waiting, confirm })
        this.notify()
      },
      onFailed: (why, hobkin) => {
        this.options.store.saveMergeAsked(target, { at: new Date(this.now()).toISOString(), state: 'failed', why, ...(hobkin ? { hobkin } : {}) })
        this.options.store.saveLanded(target, null)
        this.notify()
      },
    })
    return { message: queued.asked.message ?? 'Merging in the background…', merging: true }
  }

  private async mergeFixFactsOf(id: string, target: ReviewTarget, planned: Planned, base: string, head: string): Promise<MergeFixFacts | null> {
    const folder = (await this.options.backgroundMerge?.folderOf?.(target, head).catch(() => null)) ?? null
    const title = planned.review?.change.title ?? this.about.get(id)?.title ?? this.options.describe?.(target)?.title ?? id
    if (target.kind === 'change') {
      const card = planned.card ?? this.options.card(target.slug, target.item)
      const linked = card?.pr ? targetOfReviewId(card.pr) : null
      return {
        id,
        title,
        repository: this.options.projectRepository?.(target.slug) ?? target.slug,
        folder,
        branch: card?.branch ?? planned.review?.change.branch ?? null,
        base,
        head,
        reason: '',
        kind: 'own',
        slug: target.slug,
        item: target.item,
        ...(card?.pr && linked?.kind === 'pull' ? { pull: { number: linked.number, address: card.pr, method: 'merge', ...(linked.host ? { host: linked.host } : {}) } } : {}),
      }
    }
    const address = pullUrl(target) ?? `https://github.com/${target.owner}/${target.repo}/pull/${target.number}`
    return {
      id,
      title,
      repository: `${target.owner}/${target.repo}`,
      folder,
      branch: planned.review?.change.branch ?? planned.merge?.branch ?? null,
      base,
      head,
      reason: '',
      kind: 'mine',
      pull: { number: target.number, address, method: planned.merge?.method ?? 'merge', ...(target.host ? { host: target.host } : {}) },
    }
  }

  private async verifyAfterFix(
    _id: string,
    target: ReviewTarget,
    planned: Planned,
    base: string,
    _hobkinId: string,
    end: MergeFixEnd,
  ): Promise<AfterFixOutcome> {
    const firstLine = (text: string) => text.trim().split('\n', 1)[0]?.slice(0, 300) ?? ''
    const fallbackWhy = firstLine(end.said) || 'Conflict-fix agent finished without merging. Open the agent for details.'
    if (target.kind === 'change') {
      if (this.landingOf(target)?.state === 'merged' || this.isClosed(target)) {
        return { outcome: 'merged', message: firstLine(end.said) || `Merged into ${base}.` }
      }
      const card = this.options.card(target.slug, target.item) ?? planned.card
      const linked = card?.pr ? targetOfReviewId(card.pr) : null
      if (linked?.kind === 'pull') {
        const api = this.apiFor(linked)
        if (api) {
          try {
            const pull = JSON.parse(await api({ path: `repos/${linked.owner}/${linked.repo}/pulls/${linked.number}`, fresh: true })) as { merged?: boolean }
            if (pull.merged === true) return { outcome: 'merged', message: firstLine(end.said) || `Merged ${card!.pr}.` }
          } catch { /* fall through to failed report */ }
        }
      }
      // Never blindly land a branch when the conflict-fix agent stopped without merging (tests may fail or commits may be unreviewed).
      return { outcome: 'failed', why: fallbackWhy }
    }

    const name = `${target.owner}/${target.repo}#${target.number}`
    const api = this.apiFor(target)
    if (!api) return { outcome: 'failed', why: fallbackWhy }
    const pullPath = `repos/${target.owner}/${target.repo}/pulls/${target.number}`
    type PullState = { merged?: boolean; state?: string }
    let pull: PullState
    try {
      pull = JSON.parse(await api({ path: pullPath, fresh: true })) as PullState
    } catch (error) {
      return { outcome: 'failed', why: `${fallbackWhy} (${messageOf(error)})` }
    }
    if (pull.merged === true) return { outcome: 'merged', message: firstLine(end.said) || `Merged ${name} into ${base}.` }
    if (pull.state !== 'open') return { outcome: 'failed', why: `${name} is closed without merging.` }
    // Never blindly PUT .../merge or post a merge comment when the conflict-fix agent finished without merging.
    return { outcome: 'failed', why: fallbackWhy }
  }

  private async decide(id: string, verdict: Verdict, summary: string, confirm: string, head?: string, exact = false, selection: VerdictSelection = {}): Promise<{ message: string }> {
    if (verdict !== 'approve-merge') return this.give(id, verdict, summary, confirm, head, exact, selection)
    // A merge the user asked for is kept until it happens: one that is refused, or that waits for something first,
    // stays in the list with why, so a yes that did not land is never lost from sight.
    const target = this.target(id)
    const at = new Date(this.now()).toISOString()
    try {
      const { waiting, ...done } = await this.give(id, verdict, summary, confirm, head, exact, selection)
      // A remote queue or named host owns the merge after this receipt. An update never enters this path.
      if (waiting != null) {
        this.options.store.saveMergeAsked(target, { at, state: 'waiting', message: waiting, confirm })
        this.notify()
        return done
      }
      this.options.store.saveMergeAsked(target, null)
      this.options.store.saveLanded(target, at)
      if (this.closedOn(target)) this.retire(id, target)
      this.notify()
      return done
    } catch (error) {
      // What was never sent, because it was not what the user was shown, is no merge they asked for.
      if (!(error instanceof Unavailable && /has changed since it was shown/.test(error.message))) {
        this.options.store.saveMergeAsked(target, { at, state: 'failed', why: messageOf(error) })
        // It is not merged, whatever was recorded before, so it is listed, at the top, with why.
        this.options.store.saveLanded(target, null)
        this.notify()
      }
      throw error
    }
  }

  /** The merge the user asked for that has not happened, or undefined: one that waited is done once the change has merged. */
  private mergeAskedOf(target: ReviewTarget, landing: ReviewLanding | null): MergeAsked | undefined {
    const stored = this.options.store.mergeAsked(target)
    if (!stored) return undefined
    // The confirmation it was asked with stays in the host: the window is shown what waits, and why.
    const { confirm: _confirm, ...asked } = stored
    if (landing?.state === 'merged' || (target.kind === 'change' && asked.state === 'waiting')) {
      this.options.store.saveMergeAsked(target, null)
      return undefined
    }
    // A persisted `merging` state with no active in-memory queue entry was cut short by a host restart.
    if (asked.state === 'merging' && !this.mergeQueue?.has(reviewIdOf(target))) {
      const failed: MergeAsked = {
        at: asked.at,
        state: 'failed',
        why: asked.hobkin
          ? 'Hobkin restarted while the conflict-fix agent was running. Check the agent or press Approve and merge again.'
          : 'Hobkin restarted before this background merge finished. Press Approve and merge again.',
        ...(asked.hobkin ? { hobkin: asked.hobkin } : {}),
      }
      this.options.store.saveMergeAsked(target, failed)
      return failed
    }
    return asked
  }

  private async give(id: string, verdict: Verdict, summary: string, confirm: string, head?: string, exact = false, selection: VerdictSelection = {}): Promise<{ message: string; waiting?: string }> {
    // Done with what the token was checked against: a review prepared again meanwhile is never the one acted on.
    let planned = await this.planned(id, verdict, summary, head, exact, undefined, selection.suggestionIds)
    // An exact merge has its review to hold it to, so it is never taken for a merge without one.
    if (verdict === 'approve-merge' && planned.preview.confirm !== confirm && !exact && !selection.suggestionIds?.length) {
      const unreviewed = await this.unreviewedMerge(id, this.target(id), head).catch(() => null)
      if (unreviewed?.preview.confirm === confirm) planned = unreviewed
    }
    if (planned.preview.confirm !== confirm) throw new Unavailable('What would be sent has changed since it was shown. Look at it again before sending.')
    if (planned.preview.keepEditsOn !== selection.keepEditsOn) throw new Unavailable('Confirm the new branch for your local edits before merging.')
    const target = this.target(id)
    const result = await this.dispatchVerdict(id, target, planned)
    // A newer review may have opened while the host was answering. Never mark that commit answered.
    if (planned.review) this.answered(target, planned.review.change.head)
    return result
  }

  private async dispatchVerdict(id: string, target: ReviewTarget, planned: Planned, { background = false } = {}): Promise<{ message: string; waiting?: string }> {
    const { preview, review, card, publication, merge, plan, done, discard } = planned
    const { verdict, confirm } = preview
    if (done) return { message: done }
    if (!background) await this.verifyVerdictRange(id, planned)
    if (verdict === 'approve-merge') {
      const orderedHead = merge?.head ?? plan?.head ?? review!.change.head
      this.skipForMerge(id, orderedHead)
    }
    if (discard) return this.discarded(id, target, discard)

    if (target.kind === 'pull') {
      const where = target.host ?? 'GitHub'
      const api = this.apiFor(target)
      if (!api) throw new Unavailable(`This host posts nothing to ${where}.`)
      const name = `${target.owner}/${target.repo}#${target.number}`
      const post = async (body: PullReviewPost) => {
        // A merge may have awaited the code host's required checks since the comparison was verified.
        if (merge && review) this.verifySuggestionRevision(target, review.change.head, planned.feedback)
        const answer = await api({ method: 'POST', path: `repos/${target.owner}/${target.repo}/pulls/${target.number}/reviews`, body })
        // The comments went with it, so they are never sent twice, and neither is anything this yes posts.
        this.posted.add(confirm)
        this.markSent(target, verdict, planned.feedback)
        const receipt = JSON.parse(answer || '{}') as { html_url?: string; state?: string; commit_id?: string }
        if (review && body.commit_id === review.change.head && receipt.commit_id === body.commit_id) {
          if (verdict === 'approve' && body.event === 'APPROVE' && receipt.state === 'APPROVED') this.options.learning?.record(target, review.change, 'approved')
          if (verdict === 'request-changes' && receipt.state === 'CHANGES_REQUESTED') this.options.learning?.forget(target)
        }
        return receipt.html_url
      }
      if (merge?.asks) {
        // The review first, then the pull request read again: the merge is asked only at the commit shown.
        const posted = merge.post && !this.posted.has(confirm) ? await post(merge.post) : null
        if (background && merge.needsFix) throw new FixableMergeError(merge.needsFix)
        const went = merge.post ? (merge.mine ? 'Your comment went' : 'It was approved') : null
        const latest = JSON.parse(await api({ path: `repos/${target.owner}/${target.repo}/pulls/${target.number}` })) as { state?: string; draft?: boolean; head?: { sha?: string }; base?: { ref?: string } }
        const now = latest.head?.sha
        if (latest.state !== 'open' || latest.draft || latest.base?.ref !== merge.base) throw new Unavailable('The pull request changed. No merge comment was posted.')
        if (!now || now !== merge.head) throw new Error(`${went ? `${went} on ${where}, but ` : ''}${name} moved to ${(now ?? 'another commit').slice(0, 7)} before its merge was asked, so the merge comment was not posted.`)
        // The same yes again asks nothing more: one merge comment for one confirmation.
        if (this.options.store.mergeAsked(target)?.confirm !== confirm) await api({ method: 'POST', path: `repos/${target.owner}/${target.repo}/issues/${target.number}/comments`, body: { body: merge.asks.comment } })
        const after = merge.asks.after ?? `${where} merges it in its own time.`
        return { message: `Asked ${where} to merge ${name}${went ? (merge.mine ? ', after your comment' : ', after approving it') : ''}. ${after}${posted ? ` ${posted}` : ''}`.trim(), waiting: after }
      }
      if (merge) {
        const pullPath = `repos/${target.owner}/${target.repo}/pulls/${target.number}`
        const url = `https://github.com/${target.owner}/${target.repo}/pull/${target.number}`
        const readHead = async () => {
          const pull = JSON.parse(await api({ path: pullPath })) as { state?: string; draft?: boolean; base?: { ref?: string }; head?: { sha?: string } }
          if (pull.state !== 'open' || pull.base?.ref !== merge.base || pull.head?.sha !== merge.head) throw new Unavailable(`${name} is not open at the confirmed commit ${merge.head.slice(0, 7)}.`)
          return pull
        }
        if ((await readHead()).draft) {
          if (!this.options.gh) throw new Unavailable('GitHub cannot mark this draft ready for review.')
          await ghText(this.options.gh, ['pr', 'ready', url])
        }
        if (!this.options.gh) throw new Unavailable('GitHub required checks cannot be verified.')
        // What GitHub reports holds the merge back, checked once more now; what Hobkin could not read of it does not.
        // GitHub, which enforces its own rules, decides the merge then, and the user is told.
        const { held, fixable, unread } = await this.mergeHold(this.options.gh, target, merge)
        if (held) throw new Unavailable(held)
        const advice = unread ? ` Hobkin could not read ${unread}, so GitHub's own rules decided the merge.` : ''
        if ((await readHead()).draft) throw new Unavailable('GitHub still reports this pull request as a draft.')
        // A merge that failed after its review went is tried again with that same yes: the review does not go twice.
        const posted = merge.post && !this.posted.has(confirm) ? await post(merge.post) : null
        if (background && (fixable || merge.needsFix)) throw new FixableMergeError(fixable ?? merge.needsFix!)
        try {
          // `sha` is the commit the preview showed: GitHub refuses the merge if the pull request has moved since.
          const body = { sha: merge.head, merge_method: merge.method }
          try {
            const result = JSON.parse(await api({ method: 'PUT', path: `${pullPath}/merge`, body })) as { merged?: boolean; message?: string }
            if (result.merged !== true) throw new Error(`${name} was not merged on GitHub: ${result.message ?? 'merge not confirmed'}.`)
          } catch (error) {
            // The bottom of a stack GitHub keeps for its own endpoint, which merges it and says when it is done.
            if (!/asynchronous merge endpoint/i.test(messageOf(error))) throw error
            const queued = await this.mergedAsync(api, target, body)
            if (queued) return { message: `${queued} ${name} waits there.${advice}`, waiting: queued }
          }
        } catch (error) {
          if (merge.post) throw new Error(`${merge.mine ? 'Your comments went' : 'It was approved'} on GitHub, but it was not merged: ${messageOf(error)}`)
          throw error
        }
        const before = merge.post ? (merge.mine ? ', after your comments' : ', after approving it') : ''
        if (review?.change.head === merge.head) this.options.learning?.record(target, review.change, 'accepted-merge')
        this.merged(id)
        await this.options.onNoticeMerged?.(id)
        return { message: `Merged ${name} into ${merge.base}${before}.${advice}${posted ? ` ${posted}` : ''}` }
      }
      if (this.posted.has(confirm)) throw new Unavailable('This was posted already, so it is not posted again.')
      const posted = await post(preview.post!)
      return { message: `Posted to ${where}${posted ? `: ${posted}` : '.'}` }
    }

    if (publication) {
      const { url } = await this.options.publish!.open(publication.plan, publication.pull)
      return { message: `Opened ${url}` }
    }
    const landingAction = card?.pr ? 'mergePr' : plan?.route ?? card?.landing
    if (background && verdict === 'approve-merge' && (plan?.route === 'refreshMerge' || plan?.merges === 'conflicts' || (!plan && card?.landing === 'refreshMerge'))) {
      throw new FixableMergeError(`It conflicts with ${plan?.into ?? card?.code?.base ?? 'its base branch'}.`)
    }
    const said =
      verdict === 'approve-merge'
        ? await this.options.work().workAction(landingAction!, target.slug, target.item, { head: plan?.head ?? review!.change.head, ...(card?.pr ? { expectedPr: card.pr } : plan?.route === 'merge' && plan.tip ? { expectedTip: plan.tip } : {}), ...(plan?.keepEdits ? { keepEdits: plan.keepEdits } : {}) })
        : await this.options.work().workAction('ask', target.slug, target.item, preview.note ?? '')
    const receipt = said as { message?: unknown; ok?: boolean } | null
    if (receipt?.ok === false || (!receipt?.ok && (typeof receipt?.message !== 'string' || !receipt.message.trim()))) {
      throw new Unavailable(typeof receipt?.message === 'string' && receipt.message.trim() ? receipt.message : 'Work did not confirm this request. Check its status before retrying.')
    }
    this.markSent(target, verdict, planned.feedback)
    if (verdict === 'request-changes' && receipt?.ok === true) this.options.learning?.forget(target)
    if (verdict === 'approve-merge') {
      if (review && receipt?.ok === true && (landingAction === 'merge' || landingAction === 'mergePr') && (!plan || plan.head === review.change.head)) {
        this.options.learning?.record(target, review.change, 'accepted-merge')
      }
      const landed = this.landingOf(target)?.state === 'merged'
      this.merged(id)
      if (landed) await this.options.onNoticeMerged?.(id)
    }
    return { message: String(receipt?.message ?? 'Done.') }
  }

  private sleepAbortable(ms: number): Promise<void> {
    if (this.controller.signal.aborted) {
      return Promise.reject(new Error('Hobkin stopped while waiting for GitHub to finish the merge.'))
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer)
        reject(new Error('Hobkin stopped while waiting for GitHub to finish the merge.'))
      }
      const timer = setTimeout(() => {
        this.controller.signal.removeEventListener('abort', onAbort)
        resolve()
      }, Math.max(0, ms))
      this.controller.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Merges a pull request through GitHub's asynchronous merge, pinned to `sha`, and follows its result until GitHub says
   * merged or refused, with bounded exponential backoff, an overall deadline, and host-shutdown abort observation.
   * Null once merged; the words of a merge that was put in a queue, which is as far as GitHub says.
   */
  private async mergedAsync(api: HostApi, target: PullTarget, body: { sha: string; merge_method: MergeMethod }): Promise<string | null> {
    const path = `repos/${target.owner}/${target.repo}/pulls/${target.number}/merge-async`
    const timeoutMs = Math.max(1, this.options.mergeAsyncTimeoutMs ?? MERGE_ASYNC_TIMEOUT_MS)
    const basePollMs = Math.max(0, this.options.mergePollMs ?? 2000)
    const startedWall = Date.now()
    const startedNow = this.now()
    type Result = { status?: string; details?: { uuid?: string; message?: string } }
    let result = JSON.parse((await api({ method: 'PUT', path, body })) || '{}') as Result
    const uuid = result.details?.uuid
    let attempt = 0
    while (result.status === 'pending') {
      if (!uuid) throw new Error('GitHub took the merge but gave no way to follow it. Look at the pull request on GitHub.')
      if (this.controller.signal.aborted) {
        throw new Error('Hobkin stopped while waiting for GitHub to finish the merge.')
      }
      const elapsed = Math.max(Date.now() - startedWall, this.now() - startedNow)
      const remaining = timeoutMs - elapsed
      if (remaining <= 0) {
        const windowLabel = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`
        throw new Error(`GitHub did not finish the asynchronous merge within ${windowLabel}. Look at the pull request on GitHub.`)
      }
      const delay = basePollMs === 0 ? 0 : Math.min(MERGE_POLL_MAX_MS, basePollMs * 2 ** Math.min(attempt, 4))
      await this.sleepAbortable(Math.min(delay, remaining))
      if (this.controller.signal.aborted) {
        throw new Error('Hobkin stopped while waiting for GitHub to finish the merge.')
      }
      attempt += 1
      result = JSON.parse(await api({ path: `${path}/${uuid}`, fresh: true })) as Result
    }
    if (result.status === 'merged') return null
    if (result.status === 'enqueued') return result.details?.message ?? 'GitHub put it in its merge queue.'
    throw new Error(result.details?.message ?? `GitHub did not merge it (${result.status ?? 'no answer'}).`)
  }

  /**
   * The no the user confirmed. A pull request is closed on GitHub without merging, first, so a no never leaves one open
   * behind it. A finished change then gets Hobkin's own no, the one its card gives. With `discard-branch` the branch goes
   * last: a pull request's head branch on GitHub, or the change's own branch, which Hobkin deletes exactly as it was shown.
   * A step that fails says what was already done and stops there. Once the no went, the review leaves the list and is
   * kept in the home, as a merged one is, with the notes written on it. A change Hobkin is done with gets no no: it only
   * leaves the list. `remove` is what deletes a review.
   */
  private async discarded(id: string, target: ReviewTarget, { pull, comment, branch, deletes, declines = true }: Discard): Promise<{ message: string }> {
    const closed = pull ? await this.closePull(pull, comment) : null

    const leave = () => {
      // What closed on GitHub leaves the lists at once, as what merged does, and no AI review runs for it any more.
      if (pull) this.merged(id)
      this.options.store.saveLanded(target, new Date(this.now()).toISOString())
      if (target.kind === 'pull') this.retire(id, target)
      this.notify()
    }
    let said = closed ?? 'Removed.'
    if (target.kind === 'pull' && pull && branch) {
      const done = said.replace(/\.$/, '')
      try {
        await this.deleteHeadBranch(target, branch)
      } catch (error) {
        leave()
        throw new Error(`${done}, but its branch ${branch.ref} was not deleted: ${messageOf(error)}`)
      }
      said = `${done}, and deleted its branch ${branch.ref}.`
    }
    if (target.kind === 'change') {
      if (declines) {
        let answer: unknown
        try {
          answer = await this.options.work().workAction('decline', target.slug, target.item)
        } catch (error) {
          if (closed) throw new Error(`Its pull request was closed on GitHub, but Hobkin did not take the no: ${messageOf(error)}`)
          throw error
        }
        const no = String((answer as { message?: unknown } | null)?.message ?? 'Said no to it.')
        said = closed ? `${no} ${closed}` : no
      } else said = 'Hobkin was done with this change already, so it only left the list.'
      if (deletes) {
        const done = !declines ? 'It left the list' : closed ? `${closed} Hobkin took the no` : 'Hobkin took the no'
        try {
          const gone = await this.options.work().workAction('deleteBranch', target.slug, target.item, { expect: deletes })
          said = `${done}. ${String((gone as { message?: unknown } | null)?.message ?? `Deleted ${deletes.branch}.`)}`
        } catch (error) {
          leave()
          throw new Error(`${done}, but its branch was not deleted: ${messageOf(error)}`)
        }
      }
    }
    leave()
    return { message: said }
  }

  /**
   * Deletes a closed pull request's head branch, as the user, only while it is at the commit shown: on GitHub through gh,
   * on a named host with git, the way its code host file allows.
   */
  private async deleteHeadBranch(target: ReviewTarget, { ref, sha, repo }: PullBranch): Promise<void> {
    if (target.kind === 'pull' && target.host) {
      const ways = this.options.hostWays?.(target)
      if (!ways) throw new Unavailable(`${target.host} gives Hobkin no way to delete a branch there.`)
      return ways.deleteBranch(ref, sha)
    }
    const { gh } = this.options
    if (!gh) throw new Unavailable('This host posts nothing to GitHub.')
    const body = JSON.stringify({ query: DELETE_REF, variables: { repo, name: `refs/heads/${ref}`, before: sha } })
    const answer = await ghText(gh, ['api', '--hostname', 'github.com', '--method', 'POST', 'graphql', '--input', '-'], body)
    // GitHub answers a refused update with its reasons beside the data.
    const errors = (JSON.parse(answer || '{}') as { errors?: { message?: string }[] }).errors ?? []
    if (errors.length > 0) throw new Error(errors.map((error) => error.message ?? 'GitHub refused it.').join(' '))
  }

  /** Closes a pull request without merging it, as the user, through its own host, with their words as a comment first. */
  private async closePull(pull: PullPlace & { named: string }, comment: string | null): Promise<string> {
    const where = pull.host ?? 'GitHub'
    const api = this.apiFor({ kind: 'pull', owner: pull.owner, repo: pull.repo, number: pull.number, ...(pull.host ? { host: pull.host } : {}) })
    if (!api) throw new Unavailable(`This host posts nothing to ${where}.`)
    const send = (method: 'POST' | 'PATCH', path: string, body: unknown) => api({ method, path: `repos/${pull.owner}/${pull.repo}/${path}`, body })
    if (comment) await send('POST', `issues/${pull.number}/comments`, { body: comment })
    try {
      await send('PATCH', `pulls/${pull.number}`, { state: 'closed' })
    } catch (error) {
      if (comment) throw new Error(`Your comment went on ${where}, but it was not closed: ${messageOf(error)}`)
      throw error
    }
    return `Closed ${pull.named}${pull.host ? ` on ${pull.host}` : ''} without merging it.`
  }

  /** Tells the host something merged. What it does next never undoes the merge. */
  private merged(id: string) {
    try {
      this.options.onMerged?.(this.target(id))
    } catch (error) {
      this.options.log?.(`Review ${id}: what follows its merge failed: ${messageOf(error)}`)
    }
  }

  /** Where a finished change's pull request would go, and what it would say. Refused, with the reason, when it cannot have one. */
  private async publication(slug: string, card: ChangeCard, review: Review, producerVersion?: string | null): Promise<Publication> {
    if (card.pr) throw new Unavailable(`The pull request for this change is already open: ${card.pr}. Approve and merge it, or ask for changes.`)
    if (!this.options.publish) throw new Unavailable('This host cannot open pull requests.')
    if (!card.branch) throw new Unavailable('This change has no branch to push.')
    let plan: PublishPlan
    try {
      plan = await this.options.publish.plan(slug, card.branch)
    } catch (error) {
      throw new Unavailable(messageOf(error))
    }
    const { head, base, branch } = review.change
    const body = agentMessage({ summary: review.summary, version: producerVersion, details: `Branch: ${branch}\nBase: ${base}\nReviewed commit: ${head}` })
    return { plan, pull: { head, title: review.change.title, body } }
  }

  /**
   * A verdict that went takes its comments with it, the user's and those the review's agent kept: they are marked sent, so
   * they are never sent twice. Talk to agent on a finished change takes the user's questions to discuss too.
   */
  private markSent(target: ReviewTarget, verdict: Verdict, feedback: Planned['feedback']) {
    if (!feedback) return
    const saved = this.options.store.notes(target)
    const at = this.now()
    const sent = new Map(postedComments(feedback.notes).map(note => [note.id, note]))
    if (target.kind === 'change' && verdict === 'request-changes') {
      for (const question of questionsToDiscuss(feedback.notes)) sent.set(question.id, question)
    }
    // The editor can save while the host is posting. Do not receipt a new or edited note.
    const entries = foldNotes(saved.entries).map(note => {
      const before = sent.get(note.id)
      const took = before && note.sent == null && before.text === note.text && before.intent === note.intent &&
        before.author === note.author && before.at === note.at && before.step === note.step && JSON.stringify(before.target) === JSON.stringify(note.target)
      return { op: 'put' as const, note: took ? { ...note, sent: at } : note }
    })
    this.options.store.saveNotes(target, { entries, draft: saved.draft }, { ids: feedback.suggestions.map(item => item.id), at })
    if (feedback.suggestions.length) this.notesChanged(reviewIdOf(target), at)
  }

  /** A receipt can land in the same clock tick as a previous one. Readers only reload on an increase. */
  private notesChanged(id: string, at: number) {
    const notesAt = Math.max(at, (this.stored(id).notesAt ?? 0) + 1)
    this.set(id, { notesAt }, at)
  }

  /**
   * Prepare opted-in candidates. Other finished changes only publish existing grades and risky results.
   * Each version of one is looked at once: a change at a commit with no review yet is prepared, a change whose AI review
   * was cut short is started again, and a pull request that changed on GitHub since its review is looked at again. A
   * finished change follows only the open pull request its card explicitly names. No more than `limit` wait or run at a
   * time, so the rest are looked at as those finish. A failure is not
   * tried again until the change moves.
   */
  watch(
    entries: readonly Watched[],
    limit = 3,
    options?: { knownPulls?: { mine: readonly PullRequest[]; waiting: readonly PullRequest[]; sample: boolean } | null },
  ): void {
    if (this.controller.signal.aborted) return
    if (options && 'knownPulls' in options) {
      this.knownPulls.clear()
      const known = options.knownPulls
      if (known && !known.sample) {
        this.hasKnownPulls = true
        for (const pr of [...known.mine, ...known.waiting]) {
          const id = targetOfReviewId(pr.url)
          if (id?.kind === 'pull') this.knownPulls.set(reviewIdOf(id), pr)
        }
      } else {
        this.hasKnownPulls = false
      }
    }
    this.latestWatch = entries
    this.watchLimit = limit
    const wanted = entries.filter((entry) => entry.reviewHead !== null)
    // The host calls this as it publishes its state: the moment to see which reviewed pull requests have closed, and
    // to stop what waits or runs for a change that merged since it was queued.
    void this.sweepPulls().catch((error: unknown) => this.options.log?.(`Reviews: asking GitHub which pull requests closed failed: ${messageOf(error)}`))
    try {
      this.retireClosed()
    } catch (error) {
      this.options.log?.(`Reviews: stopping the reviews of merged changes failed: ${messageOf(error)}`)
    }
    for (const { id, head } of wanted) {
      const target = targetOfReviewId(id)
      if (target?.kind === 'pull' && head) this.observePull(target, target, head, true)
    }
    this.watchRisk(entries)
    this.finished = new Set(wanted.flatMap(({ id }) => (id.startsWith('change:') ? [id] : [])))
    this.watchedPulls = new Set(wanted.flatMap(({ id }) => (targetOfReviewId(id)?.kind === 'pull' ? [id] : [])))
    this.pullsWithoutHead = new Set(wanted.flatMap(({ id, head }) => (!head && this.watchedPulls.has(id) ? [id] : [])))
    this.pullsWithoutTimes = new Set(wanted.flatMap(({ id, openedAt, pushedAt }) => (!openedAt && !pushedAt && this.watchedPulls.has(id) ? [id] : [])))
    this.line = this.lineFor(wanted)
    this.grade(entries)
    this.dropAtWork()
    this.followPulls(entries)
    const ordered = [...wanted.filter((entry) => entry.yolo), ...wanted.filter((entry) => !entry.yolo)]
    for (const entry of ordered) this.watchOne(entry)
  }

  private autoSelected(target: ReviewTarget) {
    const id = reviewIdOf(target)
    return target.kind === 'change' ? this.finished.has(id) : this.watchedPulls.has(id)
  }

  private observationFor(target: ReviewTarget) {
    const pull = target.kind === 'pull' ? target : this.pullOfChange(target)?.pull
    return pull && this.observations.get(reviewIdOf(pull))
  }

  /** A completion for an older SHA remains history, never the result of a later push. */
  currentPullHead(target: ReviewTarget, head: string) {
    const seen = this.observationFor(target)
    return !seen || seen.head === head
  }

  /** One durable clock per hosted PR, even when Work and the integration both list it. */
  private observePull(target: ReviewTarget, pull: PullTarget, head: string, fromListing = false): PullObservation {
    const key = reviewIdOf(pull)
    const id = reviewIdOf(target)
    const { store } = this.options
    const known = this.observations.get(key)
    let seen = known ?? store.observedPull(pull)
    const listedHead = fromListing ? head : seen?.listedHead
    if (fromListing && seen?.listedHead === head) head = seen.head
    if (known?.head !== head) {
      this.cardAtLook.set(id, this.options.head?.(target) ?? null)
      this.lookedHead.set(id, head)
      const status = this.statuses.get(id)
      if (status) this.statuses.set(id, { ...status, head })
    }
    if (seen?.head !== head) {
      const previous = seen?.head ?? store.latest(target)?.review.change.head
      seen = { head, listedHead, quietUntil: previous && previous !== head ? this.now() + PULL_QUIET_MS : 0 }
      this.observations.set(key, seen)
      store.saveObservedPull(pull, seen)
      clearTimeout(this.wakes.get(key))
      this.wakes.delete(key)
      if (previous && previous !== head) {
        this.watched.delete(id)
        const queued = this.queue.findIndex((job) => job.automatic && reviewIdOf(job.target) === id && job.head !== head)
        if (queued >= 0) {
          this.queue.splice(queued, 1)
          this.set(id, { state: store.newest(target) ? 'ready' : 'idle', phase: null })
        }
        this.options.assessments?.unqueue(target, 'The pull request moved.', previous)
      }
    } else if (seen.listedHead !== listedHead) {
      seen = { ...seen, listedHead }
      store.saveObservedPull(pull, seen)
    }
    this.observations.set(key, seen)
    if (seen.quietUntil > this.now() && !this.wakes.has(key)) {
      const wake = setTimeout(() => {
        this.wakes.delete(key)
        this.watch(this.latestWatch, this.watchLimit)
      }, seen.quietUntil - this.now())
      this.wakes.set(key, wake)
    }
    return seen
  }

  private readonly followedPulls = new Map<string, { pr: string; at: number; head?: string | null; reviewHead?: string }>()

  /** Only a change's explicitly linked open pull request can move its background review to another commit. */
  private followPulls(wanted: readonly Watched[]) {
    for (const id of this.followedPulls.keys()) if (!this.finished.has(id)) this.followedPulls.delete(id)
    const activeIds = new Set(wanted.map(({ id }) => id))
    for (const id of this.idleChecked.keys()) if (!activeIds.has(id)) this.idleChecked.delete(id)
    const now = this.now()
    for (const entry of wanted) {
      const target = targetOfReviewId(entry.id)
      if (target?.kind !== 'change') continue
      const opened = this.pullOfChange(target)
      if (entry.reviewHead === null) {
        this.followedPulls.delete(entry.id)
        if (!this.options.store.newest(target)) {
          this.idleChecked.delete(entry.id)
          continue
        }
        // Observe any batched GraphQL PR head with zero REST cost.
        const knownPr = opened && !opened.pull.host && this.hasKnownPulls ? this.knownPulls.get(reviewIdOf(opened.pull)) : undefined
        const observedHead = knownPr?.head && FULL_COMMIT.test(knownPr.head) ? knownPr.head : null
        if (opened && observedHead) this.observePull(target, opened.pull, observedHead, true)
        const sig = { head: observedHead ?? entry.head ?? null, pr: opened?.pr ?? null }
        const prev = this.idleChecked.get(entry.id)
        // Check an idle review's range once per (head, pr) so existing grades publish after restart without polling every minute.
        if (prev && prev.head === sig.head && prev.pr === sig.pr) continue
        this.idleChecked.set(entry.id, sig)
        void this.lookAgain(entry.id, () => now, 'background')
        continue
      }
      if (!opened) {
        this.followedPulls.delete(entry.id)
        const sig = { head: entry.head ?? null, pr: null }
        const prev = this.idleChecked.get(entry.id)
        if (prev && prev.head === sig.head && prev.pr === null && (!sig.head || this.startFor(entry.id, sig.head))) continue
        this.idleChecked.set(entry.id, sig)
        // Keep the status and grade current without polling unchanged local branches every minute.
        void this.lookAgain(entry.id, () => now, 'background')
        continue
      }
      // Prefer the batched GraphQL listing head when present (zero per-PR REST calls).
      const knownPr = !opened.pull.host && this.hasKnownPulls ? this.knownPulls.get(reviewIdOf(opened.pull)) : undefined
      if (knownPr?.head && FULL_COMMIT.test(knownPr.head)) {
        const prev = this.followedPulls.get(entry.id)
        this.followedPulls.set(entry.id, { pr: opened.pr, at: now, head: knownPr.head, ...(entry.reviewHead ? { reviewHead: entry.reviewHead } : {}) })
        this.observePull(target, opened.pull, knownPr.head, true)
        if (this.options.sources.change.start && (!this.startFor(entry.id, knownPr.head) || prev?.head !== knownPr.head)) {
          void this.lookAgain(entry.id, () => now, 'background')
        }
        this.watchOne(entry)
        continue
      }
      const last = this.followedPulls.get(entry.id)
      const fallbackMs = this.options.followPullFallbackMs ?? (this.hasKnownPulls ? FOLLOW_PULL_FALLBACK_MS : LOOK_AGAIN_MS)
      if (last?.pr === opened.pr && last.reviewHead === entry.reviewHead && now - last.at < fallbackMs) continue
      const checking = { pr: opened.pr, at: now, head: undefined as string | null | undefined, ...(entry.reviewHead ? { reviewHead: entry.reviewHead } : {}) }
      this.followedPulls.set(entry.id, checking)
      void this.options.sources.pull.head(opened.pull, { priority: 'background' }).then(async (head) => {
        if (this.controller.signal.aborted || this.followedPulls.get(entry.id) !== checking || this.pullOfChange(target)?.pr !== opened.pr || !this.finished.has(entry.id)) return
        checking.head = head
        if (head) {
          this.observePull(target, opened.pull, head)
          if (this.options.sources.change.start && !this.startFor(entry.id, head)) await this.lookAgain(entry.id, () => now, 'background')
          if (this.controller.signal.aborted || this.followedPulls.get(entry.id) !== checking || !this.finished.has(entry.id)) return
          this.watchOne(entry)
        }
      }).catch((error: unknown) => this.options.log?.(`Review ${entry.id}: looking up its pull request failed: ${messageOf(error)}`))
    }
  }

  /**
   * Each repository's line of the finished changes handed in Work's order. One that cannot be worked out is no line:
   * every finished change is then reviewed by itself, as before there was one, and the host's log says why.
   */
  private lineFor(wanted: readonly Watched[]): Line {
    try {
      const weighed = wanted.flatMap((entry): LineChange[] => {
        const target = targetOfReviewId(entry.id)
        if (!target) return []
        // A pull request the workload names waits in its repository's line, as a change does.
        if (target.kind === 'pull') {
          // One of Hobkin's own, or one Hobkin cannot tell yet, is never built by itself, so it takes no place.
          if (this.options.ownPull && this.options.ownPull(target) !== false) return []
          const name = `${target.owner}/${target.repo}`
          // GitHub's list names its commit; an older list does not, and then it is the one this host last read of it.
          const head = this.observations.get(entry.id)?.head ?? entry.head ?? this.statuses.get(entry.id)?.head ?? this.lookedHead.get(entry.id) ?? this.options.store.latest(target)?.review.change.head ?? null
          const reviewed = this.reviewFinished(target, head)
          const failedAt = this.failedBuild(target, head)?.at
          // Its clock: when it was opened or its head committed, the later one not after now. A comment moves neither.
          const times = [entry.openedAt, entry.pushedAt].map((time) => Date.parse(time ?? '')).filter((time) => Number.isFinite(time) && time <= this.now())
          const at = times.length ? new Date(Math.max(...times)).toISOString() : entry.updatedAt
          return [{ id: entry.id, repo: `pull:${target.host ?? ''}:${name}`, name, reviewed, ...(at ? { at } : {}), ...(failedAt ? { failedAt } : {}) }]
        }
        const refreshing = this.landingOf(target)?.state === 'refreshing'
        // Its clock is when it finished; Hobkin's own time, which any write resets, only while that cannot be read.
        const at = this.options.finishedAt?.(target, entry.head ?? null) ?? entry.at
        const reviewed = this.reviewFinished(target, entry.head ?? null)
        const failedAt = this.failedBuild(target, entry.head ?? null)?.at
        const asked = entry.reviewHead ?? entry.head
        const linked = this.pullOfChange(target)?.pull
        const tried = Boolean(
          asked && (
            (reviewed && this.options.assessments?.triedToday?.(target, asked))
            || (linked && this.options.assessments?.triedToday?.(linked, asked))
          ),
        )
        return [{ id: entry.id, repo: target.slug, name: entry.project ?? target.slug, grade: entry.grade ?? null, conflict: entry.conflict ?? null, refreshing, reviewed, tried, ...(entry.yolo ? { yolo: true } : {}), ...(at ? { at } : {}), ...(failedAt ? { failedAt } : {}) }]
      })
      const kept = this.options.keepCurrent?.()
      return lineOf(weighed, { keep: kept === undefined ? KEPT_CURRENT : kept, now: this.now() })
    } catch (error) {
      this.options.log?.(`Reviews: the line of each repository could not be worked out, so everything handed in is reviewed as before: ${messageOf(error)}`)
      return { current: new Set(wanted.map((entry) => entry.id)), waits: new Map() }
    }
  }

  /** Whether Hobkin closed a change or no longer has it, as its items say. One that cannot be read is not. */
  private isClosed(target: ChangeTarget): boolean {
    try {
      return this.options.closed?.(target) ?? false
    } catch {
      return false
    }
  }

  /** Whether an agent works on a change again, as Hobkin's items say. One that cannot be read is not. */
  private isBackAtWork(target: ChangeTarget): boolean {
    try {
      return this.options.backAtWork?.(target) ?? false
    } catch {
      return false
    }
  }

  /**
   * Drops the review that only waits its turn for a change an agent works on again: its graph's place in the queue, and
   * its change review's. What is under way goes on, and one the user asked for is never dropped.
   */
  private dropAtWork() {
    if (!this.options.backAtWork) return
    const dropped = (target: ReviewTarget): target is ChangeTarget => {
      const id = reviewIdOf(target)
      return target.kind === 'change' && !this.finished.has(id) && !this.userAsked.has(id) && this.isBackAtWork(target)
    }
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const { target } = this.queue[index]!
      if (!dropped(target)) continue
      const id = reviewIdOf(target)
      this.queue.splice(index, 1)
      this.say(id, `Dropped: ${AT_WORK}`)
      this.set(id, { state: this.options.store.newest(target) ? 'ready' : 'idle', phase: null })
    }
    for (const target of this.options.assessments?.pending() ?? []) if (dropped(target)) this.options.assessments!.unqueue(target, AT_WORK)
  }

  /**
   * The user's five questions answered for a review (spec 058): the change review's own at the commit, and Hobkin's
   * scored run's from the change's card, each saying who made it. Empty when neither rated it.
   */
  private needsOf(target: ReviewTarget, head: string | null, shownAt: string | null, carried?: { from: string }): ReviewNeeds[] {
    // A change review of an older host, or a stand-in, may not answer it: then the review is not rated by it.
    const own = head ? (this.options.assessments?.needsOf?.(target, head, this.startFor(reviewIdOf(target), head)?.start) ?? null) : null
    const hobkins = target.kind === 'change' ? (this.options.card(target.slug, target.item)?.hobkinNeeds ?? null) : null
    return [own && withoutItems(own), hobkins].filter((needs): needs is ReviewNeeds => needs != null).map((needs) => {
      // A rating always names the commit it was made at; one made at another than its row's says which (spec 058).
      if (!shownAt || needs.head === shownAt) return needs
      const [rated, now] = [needs.head.slice(0, 7), shownAt.slice(0, 7)]
      const atOtherCommit =
        needs.by === 'change-review' && carried?.from === needs.head ? `Rated at ${rated}, where this review was built, before it was carried to ${now}.` : `Rated at ${rated}; the change is at ${now} now.`
      return { ...needs, atOtherCommit }
    })
  }

  /**
   * Where a review's five ratings stand at the commit the change is at (spec 063): always one of rated, rating now, waiting its
   * turn, rating again, not rated after the tries, or nothing to rate. The change review's own ratings only; Hobkin's scored
   * run's are no rating of this review and are left out.
   */
  private ratingFor(target: ReviewTarget, head: string | null, assessment: AssessmentStatus | undefined, turn: ReviewTurn | undefined, needs: readonly ReviewNeeds[]) {
    if (!this.decisionRange(target, head)) {
      const comparison = this.comparisonOf(target, head)
      if (comparison === 'pending') return { state: 'waits' as const, text: 'Not rated for the current comparison.' }
      return { state: 'nothing' as const, text: comparison === 'integrated' || comparison === 'empty' ? 'No pending changes to rate.' : 'Cannot rate this change until its base is verified.' }
    }
    const notRated = head ? (this.options.assessments?.notRatedOf?.(target, head, this.startFor(reviewIdOf(target), head)?.start) ?? undefined) : undefined
    const running = assessment?.state === 'queued' || assessment?.state === 'running'
    const files = head ? this.options.store.read(target, head)?.review.files : undefined
    const nothingToRate = files != null && files.length > 0 && files.every((file) => MARKDOWN.test(file.path))
    return ratingOf({ head, needs, running, ...(turn ? { turn } : {}), ...(notRated ? { notRated } : {}), tries: this.options.ratingTries?.() ?? 3, nothingToRate })
  }

  /** Tells the bridge each finished change's ratings that were made at the commit it is at, so YOLO mode reads the numbers the user sees. */
  private grade(wanted: readonly Watched[]) {
    const { graded, withdrawGrade, assessments } = this.options
    if (!graded || !assessments?.needsOf) return
    for (const entry of wanted) {
      const target = targetOfReviewId(entry.id)
      if (target?.kind !== 'change') continue
      const head = this.headOf(entry.id, entry.head ?? null)
      const range = this.startFor(entry.id, head)
      // A stored score may predate a retarget at this same commit. Never publish it before checking its range.
      if (!this.decisionRange(target, head)) continue
      const needs = head ? assessments.needsOf(target, head, range?.start) : null
      if (head && needs && needs.head === head && this.currentPullHead(target, head)) graded(target, head, range ? { ...needs, base: range.start } : needs)
      else if (head && range?.start && !needs) withdrawGrade?.(target, head, range.start)
    }
  }

  /**
   * A change that moved keeps its review when it still holds at the new commit: carried there, its tests run once and
   * no model asked. When it does not hold, or the carry fails, it is built again, and the log says why.
   */
  private carryOrBuild(id: string, target: ChangeTarget, head: string) {
    if (this.carrying.has(id)) return
    this.carrying.add(id)
    this.say(id, `Checking whether its review still holds at ${head.slice(0, 7)}.`)
    const build = (why: string) => {
      this.options.log?.(`Review ${id} at ${head.slice(0, 7)} is built again: ${why}`)
      this.prepare(id, { head })
    }
    void this.options.carry!(target, head)
      .then(
        (carried) => {
          if (!carried.carried) return build(carried.why)
          this.options.log?.(`Review ${id} carried from ${carried.from.slice(0, 7)} to ${head.slice(0, 7)}: ${carried.why}`)
          this.say(id, `Carried from ${carried.from.slice(0, 7)}: ${carried.why}`)
          this.set(id, { state: 'ready', phase: null, stale: false, head, preparedAt: new Date(this.now()).toISOString() })
        },
        (error: unknown) => build(`its carry failed: ${messageOf(error)}`),
      )
      .finally(() => this.carrying.delete(id))
  }

  /**
   * Whether a review is as it would be built again now: ready at the commit its change is at, from the same start, and
   * its change review finished there with a deployment verdict and its tests run. One that gave no verdict, or whose
   * tests did not run, is Hobkin's to fix, so running it again is no second cost to confirm. A host with no change
   * reviews draws only graphs, which cost nothing to draw again.
   */
  private nothingChangedSince(target: ReviewTarget, status: ReviewStatus): boolean {
    const { assessments, store } = this.options
    const { head } = status
    if (!assessments || !head || status.stale || status.phase || !store.has(target, head)) return false
    if (status.startsAt && store.read(target, head)?.review.change.base !== status.startsAt) return false
    const finished = assessments.status(target, head, status.startsAt)
    return finished.state === 'ready' && finished.summary?.deploy !== null && !assessments.testsUnrun(target, head, status.startsAt)
  }

  /**
   * Why an ask from Hobkin's agent is not built now, or undefined when it is: a change or a watched pull request out of
   * its line waits its turn there. One in no line is built.
   */
  private agentWaits(id: string, target: ReviewTarget, now: ReviewStatus): ReviewTurn | undefined {
    const inSomeLine = this.line.current.has(id) || this.line.waits.has(id)
    if (inSomeLine && !this.line.current.has(id)) return this.turnOf(id, target, now.head) ?? this.line.waits.get(id)
    return undefined
  }

  /**
   * Whether a target's review at this commit has finished: its graph is drawn and its change review, where one runs,
   * is ready or failed. Until then a change keeps the place for the longest wait.
   */
  private reviewFinished(target: ReviewTarget, head: string | null): boolean {
    const comparison = this.comparisonOf(target, head)
    if (comparison === 'integrated' || comparison === 'empty') return true
    if (head == null || !this.options.store.has(target, head) || this.preparing(reviewIdOf(target))) return false
    const start = this.startFor(reviewIdOf(target), head)
    if (start?.stale) return false
    if (!this.reviewsChange(target)) return true
    const state = this.options.assessments!.status(target, head, start?.start).state
    return state === 'ready' || state === 'failed'
  }

  /** The last failed build of a target that still holds at this commit: none once a review was built there. */
  private failedBuild(target: ReviewTarget, head: string | null): BuildFailed | null {
    const id = reviewIdOf(target)
    if (!this.failures.has(id)) {
      try {
        this.failures.set(id, this.options.store.buildFailed(target))
      } catch (error) {
        this.options.log?.(`Review ${id}: its last failed build could not be read, so it is tried as before: ${messageOf(error)}`)
        this.failures.set(id, null)
      }
    }
    const failed = this.failures.get(id) ?? null
    if (!failed || (failed.head != null && failed.head !== head)) return null
    return head != null && this.options.store.has(target, head) ? null : failed
  }

  /** Keeps a failed build, or forgets one once a review is built. A record that cannot be kept is said in the log. */
  private keepFailure(target: ReviewTarget, failed: BuildFailed | null) {
    const id = reviewIdOf(target)
    if (!failed && !this.failures.get(id)) return
    this.failures.set(id, failed)
    try {
      this.options.store.saveBuildFailed(target, failed)
    } catch (error) {
      this.options.log?.(`Review ${id}: its failed build could not be kept, so a restart tries it again: ${messageOf(error)}`)
    }
  }

  /** Why a change waits instead of being built by itself, and how many are ahead of it in its repository's line. */
  private turnOf(id: string, target: ReviewTarget, head: string | null): ReviewTurn | undefined {
    if (this.preparing(id)) return undefined
    // A pull request the workload does not name waits for the user's Start AI review.
    if (target.kind === 'pull' && !this.watchedPulls.has(id)) return { ahead: 0, why: PULL_ASKED }
    if (target.kind === 'change' && !this.finished.has(id)) return this.isBackAtWork(target) ? { ahead: 0, why: AT_WORK } : undefined
    const waits = this.line.waits.get(id)
    if (!waits) return undefined
    // What waits gets no review, and so no agent goes back to it by itself: the row says so (spec 058).
    const unchecked = head != null && this.options.store.newest(target) ? ' Its review is of an older commit, so nothing checks this one by itself.' : ' Not reviewed yet, so nothing checks it by itself.'
    const read = this.statuses.get(id)?.head ?? this.lookedHead.get(id)
    const list = `${target.kind === 'pull' && target.host ? target.host : 'GitHub'}'s list`
    const unnamed = !this.pullsWithoutHead.has(id)
      ? ''
      : read
        ? ` ${list} did not say its commit, so the line goes by ${read.slice(0, 7)}, the one Hobkin last read.`
        : ` ${list} did not say its commit, and Hobkin has read none of it yet.`
    const untimed = !this.pullsWithoutTimes.has(id)
      ? ''
      : `${unnamed ? ' Nor did it say' : ` ${list} did not say`} when it was opened or pushed, so its wait counts from its last update there.`
    return { ahead: waits.ahead, why: `${waits.why}${unchecked}${unnamed}${untimed}` }
  }

  /** The background's look at one thing to prepare, at the version it is at now. Never throws: the host publishes around it. */
  private watchOne({ id, head: card = null, updatedAt = null, reviewHead, yolo }: Watched) {
    const { store } = this.options
    try {
      const target = targetOfReviewId(id)
      if (!target) return
      // A finished change, or a pull request the workload names, is built by itself only in its repository's line (spec 058).
      if (!this.line.current.has(id)) return
      const newest = store.newest(target)
      const followed = target.kind === 'change' ? this.followedPulls.get(id)?.head : undefined
      if (followed === null || (reviewHead && this.followedPulls.has(id) && followed !== reviewHead)) return
      const pull = target.kind === 'pull' ? target : this.pullOfChange(target)?.pull
      const observed = pull && this.observations.get(reviewIdOf(pull))
      const listed = card ? observed?.head ?? card : null
      const head = reviewHead ?? (target.kind === 'change' ? followed ?? store.latest(target)?.review.change.head ?? card : listed)
      if (pull && target.kind === 'change' && followed == null) return
      if (!pull && !reviewHead && newest && card && head !== card) return
      if (observed && observed.quietUntil > this.now()) return
      const version = versionOf(head, head ? null : updatedAt)
      // A build that failed here is tried again once a day has passed, in its turn, and not before.
      const failed = this.failedBuild(target, head)
      if (failed && this.now() - Date.parse(failed.at) < FAILED_WAITS_MS) return
      const unseen = this.visibilityDue(target, head)
      if (this.watched.get(id) === version && !failed && !unseen) return
      // Wait until an update has returned. Closed pulls and commits already ordered for merge do not need preparation.
      if (this.landingOf(target) || this.closedOn(target) || this.mergeOrdered(target, head)) return
      // A pull request of Hobkin's own change is reviewed as that change, never again by itself; one that cannot be told yet waits.
      const own = target.kind === 'pull' && this.options.ownPull ? this.options.ownPull(target) : false
      if (own === null) return
      const retargeted = this.startFor(id, head)?.stale === true
      if (target.kind === 'change' && retargeted && !reviewHead) return
      if (this.queue.length + this.running.size >= this.watchLimit || this.statuses.get(id)?.phase) {
        if (!this.statuses.get(id)?.phase && (yolo || unseen || observed?.quietUntil) && (this.watched.get(id) !== version || unseen)) {
          this.retryWhenFree = true
        }
        return
      }
      if (unseen) return this.rateVisibility(target, head!)
      this.watched.set(id, version)
      if (own) return
      const comparison = this.comparisonOf(target, head)
      if (comparison === 'integrated' || comparison === 'empty') return
      const newBase = retargeted || comparison === 'unknown'
      const moved = head ? !store.has(target, head) || newBase : updatedAt ? Date.parse(updatedAt) > (newest?.at ?? 0) : false
      if (newest && moved && followed && target.kind === 'change' && this.options.carry) this.carryOrBuild(id, target, followed)
      else if (!newest || moved) {
        this.prepare(id, { head: pull ? head : reviewHead ?? null, automatic: true })
      } else if (target.kind === 'change' && head && this.assessmentDue(target, head)) {
        // Never started at this commit, or cut short by a quit or a crash: it starts, once.
        const stored = store.read(target, head)
        if (stored && this.options.sources.change.start) this.prepare(id, { head, automatic: true })
        else if (stored) this.assess(target, stored.review)
      }
    } catch (error) {
      this.options.log?.(`Review ${id} was not prepared in the background: ${messageOf(error)}`)
    }
  }

  /** Target whose finished assessment needs visibility re-rated: the change itself, or its linked PR review on disk. */
  private visibilityTarget(target: ReviewTarget, head: string | null): { reviewTarget: ReviewTarget; base?: string } | null {
    if (target.kind !== 'change' || !head || !this.decisionRange(target, head)) return null
    const base = this.startFor(reviewIdOf(target), head)?.start
    if (this.options.assessments?.visibilityDue?.(target, head, base)) return { reviewTarget: target, ...(base ? { base } : {}) }
    const linked = this.pullOfChange(target)?.pull
    if (linked && this.options.assessments?.visibilityDue?.(linked, head, base)) return { reviewTarget: linked, ...(base ? { base } : {}) }
    return null
  }

  /** Whether a finished change's review rated its visibility before anything was known of its project's monitoring, and can ask for it now (spec 106). */
  private visibilityDue(target: ReviewTarget, head: string | null): boolean {
    return this.visibilityTarget(target, head) !== null
  }

  /** Asks for that one score, which costs one short question where building the review again costs a whole one. */
  private rateVisibility(target: ReviewTarget, head: string): void {
    const resolved = this.visibilityTarget(target, head)
    if (!resolved) return
    const stored = this.options.store.read(resolved.reviewTarget, head) ?? this.options.store.read(target, head)
    const files = (stored?.review.files ?? []).filter(({ status }) => status !== 'unchanged')
    void this.options.assessments!.rateVisibility(resolved.reviewTarget, head, files)
      .then((rated) => {
        if (rated) {
          if (target.kind === 'change' && resolved.reviewTarget.kind === 'pull') {
            const needs = this.options.assessments?.needsOf?.(resolved.reviewTarget, head, resolved.base)
            if (needs && needs.head === head && this.currentPullHead(target, head)) {
              const base = resolved.base ?? this.options.assessments?.status(resolved.reviewTarget, head).summary?.range?.base ?? needs.base
              this.options.graded?.(target, head, base ? { ...needs, base } : needs)
            }
          }
          this.notify()
        }
        // This look sends Work the new ratings, and asks for the next change that waits for the same.
        this.watch(this.latestWatch, this.watchLimit)
      })
      .catch((error: unknown) => this.options.log?.(`Review ${reviewIdOf(target)}: its visibility could not be rated again: ${messageOf(error)}`))
  }

  close(): void {
    this.mergeQueue?.close()
    for (const wake of [...this.wakes.values(), ...this.mergeAgain.values()]) clearTimeout(wake)
    this.wakes.clear()
    this.mergeAgain.clear()
    this.controller.abort()
    this.queue.length = 0
    this.options.assessments?.close()
  }
}

/** Whether `step` is a step of the review, numbered from 1. */
function isStepNumber(step: number, review: Review): boolean {
  return Number.isInteger(step) && step >= 1 && step <= review.story.length
}

/** The ratings as a window is sent them: what would raise each score is for Work alone (spec 106), and a list is read again and again. */
function withoutItems(needs: ReviewNeeds): ReviewNeeds {
  const scores = Object.entries(needs.scores).map(([name, { items: _items, ...score }]) => [name, score])
  return { ...needs, scores: Object.fromEntries(scores) as ReviewNeeds['scores'] }
}

/** A change review's status as a list shows it: the steps and the log are for the review that is open. */
function forList({ steps: _steps, log: _log, ...status }: AssessmentStatus): AssessmentStatus {
  return status
}

/** Both sides of every file the review points into: the change's own, and the unchanged files context reads. */
function filesOf(captured: readonly { id: string; path: string; oldPath?: string; base: string | null; head: string | null; binary: boolean }[], headFiles: ReadonlyMap<string, string>, review: Review): ReviewFileContents[] {
  return review.files.map((file) => {
    const found = captured.find((entry) => entry.id === file.id)
    if (found) return { fileId: file.id, path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}), base: found.base, head: found.head, binary: found.binary }
    const text = headFiles.get(file.path) ?? null
    return { fileId: file.id, path: file.path, base: text, head: text, binary: false }
  })
}
