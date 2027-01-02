import { unavailableCi } from '#shared/review/ci.ts'
/**
 * Change Review's place in the host: where its changes are read from, what is prepared in the background, the change
 * review that tells each one, and the commands the window runs. Specs: 005-review-model (S6), 009-review-notes,
 * 024-github, 032-change-review.
 */
import { open } from 'node:fs/promises'
import { constants, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { paths, readItems, readProject, readProjects } from 'hobkin/src/cli/work/store.mjs'
import { defaultBranch, knownDefaultBranch, reviewBranchGap } from 'hobkin/src/cli/work/tree.mjs'
import { whyProjectWaits } from 'hobkin/src/cli/work/controls.mjs'
import { readinessOf } from 'hobkin/src/cli/work/yolo.mjs'
import { partWords } from 'hobkin/src/cli/work/yolo-parts.mjs'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import type { ChangeScores, FinishedChange, ReviewPulls, WorkState } from '#shared/protocol/work.ts'
import type { GrammarAsk } from '#shared/review/grammar.ts'
import type { PlaceAsk } from './comment-places.ts'
import { pullUrl, reviewIdOf, targetOfReviewId, type ReviewTarget } from '#shared/review/ids.ts'
import { readNeeds, type ReviewNeeds } from '#shared/review/needs.ts'
import type { ReviewLanding } from '#shared/review/status.ts'
import type { Vicinity } from '#shared/review/vicinity.ts'
import { Unavailable, type HostHandlers } from '../commands.ts'
import { REFRESH_HANDED_OFF } from 'hobkin/src/cli/work/refresh.mjs'
import { codeOf, type RefreshFacts } from './refresh-code.ts'
import type { StackFacts } from './stack.ts'
import type { PiModelRuntime } from '../pi.ts'
import { changeReview } from '../../../packages/change-review/src/pipeline.ts'
import { piModelRunner } from './agent.ts'
import { Assessments, gitIn } from './assessment.ts'
import { githubApi, namedApi, readCodeHosts, type CodeHosts, type HostApi } from './code-hosts.ts'
import { createGitHubRestClient } from './github-client.ts'
import { reviewCode, reviewMap } from './guide.ts'
import { mergePlan } from './landing.ts'
import type { BackgroundMergeSeat } from './merge-queue.ts'
import { checkerForReview, reviewModelChecks } from './model-checks.ts'
import { reviewPropertyChecks } from './property-verification.ts'
import { pullChecks, readCiStatus } from './pull-checks.ts'
import { monitoringLines } from './ratings.ts'
import { capOf, triesOf } from './rules.ts'
import { GradesBridge, type ChangeTarget } from './grades.ts'
import { carryReview } from './carry.ts'
import { withRequests } from './requests.ts'
import { reviewLearning } from './learning.ts'
import { keepEvidence, projectOfReview, reviewChecks } from './check-evidence.ts'
import { recordUsage } from './usage.ts'
import { cleanUp, READ_KEPT_MS, type CleanUp } from './cleanup.ts'
import { chatTeller, mergedReviewTeller, readyReviewIds } from './notify.ts'
import type { WhoIsMe } from './owner.ts'
import { peopleFinder, pullPeople } from './people.ts'
import { findGh, type GhCall } from './gh.ts'
import { pullCheckout, pullHeadFetch, type PullTarget, type Say } from './pull-checkout.ts'
import { Reviews, type Watched } from './reviews.ts'
import type { RiskWork } from './risk-fix.ts'
import { samplePullSource } from './sample-source.ts'
import { gitPublisher } from './publish.ts'
import { changeSource, pullSource, type SourceReadOptions } from './sources.ts'
import { reviewStore } from './store.ts'
import { scanVicinity, type ScanRun } from './vicinity-scan.ts'

export interface ReviewSeat {
  root: string
  /** Change reviews run, with the real models. Otherwise the host prepares graphs alone, and nothing is spent. */
  live: boolean
  /** Hobkin's data folder. Throws, with the reason, while Hobkin is not open in this host. */
  data: () => string
  /** Work mode as the Work screen has it, with the finished changes. */
  work: () => WorkState | null
  /**
   * Hobkin's work actions, and its way to show its chat again after a line was posted for it. Throws, with the reason,
   * while Hobkin is not open in this host.
   */
  app: () => { workAction(action: string, slug?: unknown, value?: unknown, extra?: unknown): Promise<unknown>; requestRefresh?(): void }
  runtime: () => Promise<PiModelRuntime | undefined>
  onAgentRequestFailure?: () => void
  /**
   * gh, to read pull requests, which are checked out on this Mac to be reviewed. Without it a pull request reads as the
   * sample change, as the GitHub page shows sample data.
   */
  gh?: GhCall
  /** Something merged on the user's word: its pull request leaves GitHub's lists at once, and they are read again, so the issue it fixed leaves too. */
  merged?: (pull: { repo?: string; number?: number; url?: string }) => void
  /** Queues confirmed `approve-merge` verdicts in the background and auto-spawns a conflict-fix agent on conflicts. */
  backgroundMerge?: BackgroundMergeSeat
  log?: (line: string) => void
}

const finishedIn = (work: WorkState | null): FinishedChange[] => (work?.finished ?? []).flatMap((group) => group.changes)

/** Item states in which Hobkin's work on an item is back in the queue or running (`runnableStates` in Hobkin's store), and those of finished work. */
const WORKING = ['open', 'doing', 'stuck']
const FINISHED = ['branch', 'pr']
/** Item states of work Hobkin closed: merged, declined from its card, dropped, or done another way. */
const CLOSED = ['merged', 'declined', 'dropped', 'done']

/** The folders Hobkin keeps its projects in: the one each was chosen from, or Hobkin's own copy of it. */
const projectFolders = (data: string) => readProjects(data).map((project) => project.path ?? paths(data, project.slug).clone)

/** gh as git's way to sign in to GitHub, the way `gh auth setup-git` would set it, for Hobkin's own clones only. */
function ghCredentialHelper(): string | null {
  const gh = findGh()
  return gh ? `!${JSON.stringify(gh)} auth git-credential` : null
}

/**
 * The home's code hosts besides GitHub (spec 048, entry 13), read from its code host file each time, so an edit counts
 * at once. A file that cannot be read stops only what goes to a named host: GitHub's reviews never wait on it.
 */
function codeHostsSeat(seat: ReviewSeat, sharedGithubApi: HostApi | null = null) {
  const strict = (): CodeHosts => readCodeHosts(seat.data())
  const known = (): CodeHosts => {
    try {
      return strict()
    } catch (error) {
      seat.log?.(`Reviews: ${error instanceof Error ? error.message : String(error)}`)
      return { hosts: [], emails: [], agents: [] }
    }
  }
  const hostOf = (name: string) => strict().hosts.find((host) => host.name === name)
  /** A named host's API for a pull request's repository; null for GitHub, which gh answers. */
  const apiOf = (target: PullTarget): HostApi | null => {
    if (!target.host) return null
    const host = hostOf(target.host)
    if (!host) throw new Error(`${target.host} is not a code host the code host file names.`)
    return namedApi(host, target)
  }
  /** A review checks out a named host's repository only where the code host file allows it, or names a tree of the host's own. */
  const checksOut = (target: ReviewTarget) => {
    if (target.kind !== 'pull' || !target.host) return true
    try {
      const host = hostOf(target.host)
      return host?.checkout === true || host?.tree != null
    } catch {
      return false
    }
  }
  /** Who the user is on a pull request's host: their login there, their addresses and the agents that work there for them. */
  const whoIsMe = async (target: PullTarget): Promise<WhoIsMe> => {
    const { emails, agents } = known()
    let viewer: string | null = null
    try {
      const api = apiOf(target) ?? sharedGithubApi ?? (seat.gh ? githubApi(seat.gh) : null)
      viewer = api ? ((JSON.parse(await api({ path: 'user', priority: 'background' })) as { login?: string }).login ?? null) : null
    } catch {
      // Not said: their login then counts for nothing, and their addresses still do.
    }
    return { viewer, emails, agents: agents.filter((agent) => agent.host === (target.host ?? 'github')).map((agent) => agent.login) }
  }
  const named = () => known().hosts.map(({ name, web }) => ({ name, web }))
  const quietHostOf = (name: string) => {
    try {
      return hostOf(name)
    } catch {
      return undefined
    }
  }
  /** The review tree a named host keeps of its own, used in place of Hobkin's worktree. */
  const treeOf = (target: ReviewTarget) => (target.kind === 'pull' && target.host ? (quietHostOf(target.host)?.tree ?? null) : null)
  // People found by the home's lookup, kept in its client folder (entry 27).
  const find = peopleFinder({ file: () => join(seat.data(), 'client', 'people.json'), lookup: () => known().people })
  const peopleOf = (target: PullTarget, facts: { author: string | null; description: string }) => pullPeople({ target, ...facts, agents: known().agents, find })
  return { hostOf: quietHostOf, apiOf, checksOut, whoIsMe, named, treeOf, emails: () => known().emails, peopleOf }
}

/** What a review's change is, for Make it a stack: set once per review seat, read by `review.stack`. */
export const stackFacts = new WeakMap<Reviews, (id: string) => Promise<StackFacts>>()

/** What a review's change is, for Code stale, refresh: set once per review seat, read by `review.refresh-code`. */
export const refreshFacts = new WeakMap<Reviews, (id: string) => Promise<RefreshFacts>>()

const pullGrades = new WeakMap<Reviews, (work: WorkState | null) => Promise<void>>()

/**
 * Forward verified grades from already-completed pull request assessments on disk to their matching finished Work
 * changes, so a PR reviewed under `pr:...` (before startup or before Work linked it) still records its scores.
 */
export function syncPullGrades(reviews: Reviews, work: WorkState | null): Promise<void> {
  return pullGrades.get(reviews)?.(work) ?? Promise.resolve()
}

export function hostReviews(seat: ReviewSeat): Reviews {
  const githubClient = seat.gh ? createGitHubRestClient(seat.gh, { log: seat.log }) : null
  const hosts = codeHostsSeat(seat, githubClient?.api ?? null)
  // This side learns the named hosts' pages at once, when Hobkin is open, so their pull requests read as reviews.
  try {
    seat.data()
    hosts.named()
  } catch {
    // Hobkin is not open yet: they are learned the first time the file is read.
  }
  const find = (slug: string, item: string) => finishedIn(seat.work()).find((change) => change.slug === slug && change.item === item) ?? null
  /** Hobkin's data folder, or null while Hobkin is not open in this host. */
  const dataNow = () => {
    try {
      return seat.data()
    } catch {
      return null
    }
  }
  // Hobkin's own rule: the folder the project was chosen from, or Hobkin's own copy of it.
  const repoOf = (slug: string) => {
    const data = seat.data()
    const repo = readProject(data, slug)?.path ?? paths(data, slug).clone
    return existsSync(repo) ? repo : null
  }
  // Hobkin says in its chat when a review is ready, with no model turn. Only a live host tells it, as only a live host
  // runs change reviews; the scripted one keeps Hobkin's chat as it is.
  const noticeOptions = { data: seat.data, refresh: () => seat.app().requestRefresh?.(), log: seat.log }
  const tell = seat.live ? chatTeller(noticeOptions) : undefined
  const describe = (target: ReviewTarget) => {
    const change = target.kind === 'change' ? find(target.slug, target.item) : null
    return change && { title: change.title, project: change.project }
  }
  // The branch each project merges into, as Hobkin finds it with git and no network, kept once found.
  const into = new Map<string, string>()
  const intoOf = async (repo: string) => {
    if (!into.has(repo)) into.set(repo, await defaultBranch(repo))
    return into.get(repo)!
  }
  /** The branch a project merges into, once found: it is asked of git the first time, so the next status names it. */
  const intoNow = (slug: string) => {
    const repo = repoOf(slug)
    if (!repo) return null
    if (!into.has(repo)) void intoOf(repo).catch(() => {})
    return into.get(repo) ?? null
  }
  /** Work records a merge and a request to update for review separately. */
  const landing = (target: Extract<ReviewTarget, { kind: 'change' }>): ReviewLanding | null => {
    const item = readItems(seat.data(), target.slug).find((entry) => entry.id === target.item)
    if (!item) return null
    const handOff = item.withMainAgent
    const handed = handOff?.doing === REFRESH_HANDED_OFF && Date.parse(handOff.until ?? '') > Date.now()
    const updating = WORKING.includes(item.state) && item.refreshForReview
    if (item.state !== 'merged' && !updating && !handed) return null
    const repo = repoOf(target.slug)
    const branch = repo ? into.get(repo) : undefined
    // Found once, so a status asked for a moment later names it.
    if (repo && !branch) void intoOf(repo).catch(() => {})
    if (item.state === 'merged') {
      const sha = item.landed?.sha ?? undefined
      const at = item.mergedAt ?? item.landed?.at ?? undefined
      return { state: 'merged', ...(sha ? { sha } : {}), ...(at ? { at } : {}), ...(branch ? { into: branch } : {}), message: `Merged${branch ? ` into ${branch}` : ''}${sha ? ` at ${sha.slice(0, 7)}` : ''}.` }
    }
    const at = handed ? handOff.at : item.refreshForReview?.at
    let message: string
    if (handed) message = 'The main agent was asked to update the branch and run checks. Review and approve the result separately.'
    else if (item.state === 'doing') message = `Work is refreshing the branch against ${branch ?? 'its default branch'}. The new commit needs review and approval.`
    else {
      const project = readProject(seat.data(), target.slug)
      const held = project && whyProjectWaits(seat.data(), project)
      message = typeof item.lastError === 'string' && item.lastError ? `The last refresh did not finish: ${item.lastError}`
        : held ? `The refresh is queued but ${held}. No merge has been confirmed.` : 'The update is queued. A new review and approval are required.'
    }
    return { state: 'refreshing', ...(at ? { at } : {}), ...(branch ? { into: branch } : {}), message }
  }
  /** Whether a pull request is one of Hobkin's changes opened, as its items say, whatever state each is in. Null while Hobkin cannot be read. */
  const ownPull = (target: PullTarget, mergeHead?: string): boolean | null => {
    try {
      const data = seat.data()
      const id = reviewIdOf(target)
      const opened = (pr: unknown) => {
        const named = typeof pr === 'string' ? targetOfReviewId(pr) : null
        return named != null && reviewIdOf(named) === id
      }
      return readProjects(data).some(({ slug }) => readItems(data, slug).some((item) => (!mergeHead || item.explicitMergeHead === mergeHead) && opened(item.pr)))
    } catch {
      return null
    }
  }
  // Work and Review may be in separate processes. Read the item's pin again before spending a worker.
  const store = reviewStore(seat.root)
  const projectRepository = (slug: string) => {
    const project = seat.work()?.projects.find(p => p.slug === slug)
    return project ? project.repo ?? null : undefined
  }
  const learning = seat.live ? reviewLearning(seat.root, { data: dataNow, log: seat.log }) : undefined
  const explicitMerge = (target: ReviewTarget, head: string): boolean => {
    if (store.explicitMergeHead(target) === head) return true
    if (target.kind === 'pull') return ownPull(target, head) === true
    try {
      return readItems(seat.data(), target.slug).some((item) => item.id === target.item && item.explicitMergeHead === head)
    } catch {
      return false // Work has not opened in this host yet.
    }
  }
  /** Where Hobkin's own work on a finished change stands, for what Hobkin does when its AI review says risky (spec 032, A37). */
  const ownWork = (target: Extract<ReviewTarget, { kind: 'change' }>): RiskWork | null => {
    const data = seat.data()
    const project = readProject(data, target.slug)
    const item = readItems(data, target.slug).find((entry) => entry.id === target.item)
    if (!project || !item) return null
    const change = find(target.slug, target.item)
    const at = WORKING.includes(item.state) ? 'working' : FINISHED.includes(item.state) ? 'finished' : 'over'
    return { at, head: change?.head ?? null, left: change?.left ?? null, held: whyProjectWaits(data, project) }
  }
  // A pull request is reviewed on this Mac: in the user's clone of its repository, else in a clone of Hobkin's own.
  const checkout = seat.gh ? pullCheckout({ root: seat.root, folders: () => projectFolders(seat.data()), gh: seat.gh, credentialHelper: ghCredentialHelper(), hostOf: hosts.hostOf }) : undefined
  /** Synchronous Work project slug lookup for read-only exact-head property verification evidence. */
  const propertySlugOf = (target: ReviewTarget): string | null => {
    if (target.kind === 'change') return target.slug
    if (target.host) return null
    const repo = `${target.owner}/${target.repo}`.toLowerCase()
    return seat.work()?.projects.find((project) => project.repo?.toLowerCase() === repo)?.slug ?? null
  }
  /** The models a review asks, with each call's tokens kept in that review's folder (spec 058). */
  const modelFor = (folder: string) =>
    piModelRunner({
      root: seat.root,
      data: seat.data,
      runtime: seat.runtime,
      onAgentRequestFailure: seat.onAgentRequestFailure,
      onUsage: (call) => recordUsage(folder, call),
    })
  /** The finished Work change whose pull request is `target`, or null when `target` is not a finished Work PR. */
  const changeOfPull = (target: ReviewTarget): ChangeTarget | null => {
    if (target.kind === 'change') return target
    const id = reviewIdOf(target)
    const listed = finishedIn(seat.work()).find((change) => pullId(change.pr) === id)
    if (listed) return { kind: 'change', slug: listed.slug, item: listed.item }
    const data = dataNow()
    if (!data) return null
    try {
      for (const { slug } of readProjects(data)) {
        const matched = readItems(data, slug).find((item) => FINISHED.includes(item.state) && typeof item.pr === 'string' && pullId(item.pr) === id)
        if (matched) return { kind: 'change', slug, item: matched.id }
      }
    } catch {
      return null
    }
    return null
  }
  const grades = new GradesBridge({
    root: seat.data,
    resolveTarget: changeOfPull,
    onRecorded: () => {
      try {
        seat.app().requestRefresh?.()
      } catch {
        // Hobkin is not open yet.
      }
    },
    ...(seat.log ? { log: seat.log } : {}),
  })
  const sendGrade = (target: ReviewTarget, head: string, needs: ReviewNeeds) =>
    grades.send(target, needs, head).catch((error: unknown) => {
      seat.log?.(`Grades of ${reviewIdOf(target)} could not be sent: ${error instanceof Error ? error.message : String(error)}`)
      return null
    })
  // The change review of each finished change and each pull request asked for (spec 032): their own tests run in a
  // review worktree, and the Reviewer and the blind check go to the tiers. Only a live host runs it: the scripted one
  // runs no tests and asks no model.
  const assessments = seat.live
    ? new Assessments({
        onChange: () => reviews.notify(),
        onStarting: (target, head, base) => grades.withdraw(target, head, base),
        observations: learning?.observations,
        explicitMerge,
        root: seat.root,
        repoOf,
        propertyEvidence: (target, head) => {
          const data = dataNow()
          const slug = propertySlugOf(target)
          return data && slug ? reviewPropertyChecks({ slug, head }, { data: () => data, log: seat.log }) : []
        },
        ...(checkout ? { pullRepo: (target, head, say) => checkout.repoFor(target, head, say) } : {}),
        // A code host's own tree, for a repository too large to check out whole (entry 15).
        hostTree: hosts.treeOf,
        // A review made before anything was known of its project's monitoring has its visibility asked for again once something is (spec 106).
        visibility: { monitoring: (target) => projectMonitoring(seat, target, changeOfPull), model: modelFor, tries: () => triesOf(seat.work()?.yolo?.rules) },
        run: async (request) => {
          const model = modelFor(request.out)
          // Hobkin's TLC runs at the head of the change's models, which the Reviewer weighs like tests that ran (050-tla-proofs).
          const modelChecks = await reviewModelChecks(request, { data: seat.data, log: seat.log })
          // What Hobkin's readiness record says of the project's monitoring and its way back, for the visibility rating (spec 058).
          const monitoring = projectMonitoring(seat, request.target, changeOfPull)
          const tries = triesOf(seat.work()?.yolo?.rules)
          // A named code host's checks are read through its own API, as the code host file names it. Hobkin's own change
          // whose branch has a pull request has its CI read through that pull request, at the change's commit (spec 087).
          const linked = request.target.kind === 'change' ? targetOfReviewId(find(request.target.slug, request.target.item)?.pr ?? '') : null
          const ciTarget = request.target.kind === 'pull' ? request.target : linked?.kind === 'pull' ? linked : null
          const hostedChecks = ciTarget ? await pullChecks({ target: ciTarget, head: request.head, gh: seat.gh, apiOf: hosts.apiOf, github: githubClient?.api, ...(githubClient ? { githubClient } : {}), priority: 'interactive' }) : undefined
          // Pull requests never execute untrusted repository tests locally on this host; they rely on hosted CI checks.
          // Local finished changes honor the project's or Work's checks mode (spec 098).
          const data = dataNow()
          const project = data ? await projectOfReview(data, request.target).catch(() => null) : null
          const checks = request.target.kind === 'pull' ? 'hosted' : (data ? reviewChecks(data, project) : 'again')
          const propertyChecks = data && project ? reviewPropertyChecks({ slug: project, head: request.head }, { data: () => data, log: seat.log }) : []
          const result = await changeReview({ ...request, model, modelChecks, checkModel: checkerForReview(request.target, seat.data), verifyCoverage: request.target.kind === 'change', ...(propertyChecks.length ? { propertyChecks: { head: request.head, rows: propertyChecks } } : {}), ...(hostedChecks ? { hostedChecks } : {}), ...(checks === 'again' ? {} : { checks }), ...(monitoring ? { monitoring } : {}), ...(tries ? { ratingTries: tries } : {}) })
          for (const problem of result.problems) seat.log?.(`Change review at ${request.head.slice(0, 7)}: ${problem}`)
          // What it learned of the project's test files at this commit is kept by content, whatever the choice, so no
          // other reader runs it again. Without a project Hobkin can name, nothing is kept.
          if (data && project) await keepEvidence({ root: data, project, cwd: request.cwd, head: request.head, graph: result.graph, ...(hostedChecks ? { hostedChecks } : {}), ...(seat.log ? { log: seat.log } : {}) })
          return { units: result.units, storyBy: result.storyBy, answer: result.answer }
        },
        // Told once for each run that finishes, with the review to open.
        onReady: async ({ target, head, summary, request }) => {
          if (!await reviews.currentAssessment(target, head, summary.range?.base)) return
          const needs = assessments?.needsOf(target, head, summary.range?.base)
          if (needs) {
            const base = summary.range?.base ?? needs.base
            await sendGrade(target, head, base ? { ...needs, base } : needs)
          }
          const about = describe(target)
          const named = target.kind === 'change' ? { title: target.item, project: target.slug } : { title: `#${target.number}`, project: `${target.owner}/${target.repo}` }
          void tell?.({ id: reviewIdOf(target), kind: target.kind, title: request?.title ?? about?.title ?? named.title, project: request?.project ?? about?.project ?? named.project, head, at: summary.at, summary })
          // Risky on Hobkin's own change: an agent goes back to make it safe, or the user hears what is left (A37, A38).
          void reviews.settleRisk(reviewIdOf(target))
        },
        log: seat.log,
      })
    : undefined
  /** How many reviews each repository keeps current, when the workload names a whole number (spec 058). */
  const keepCurrent = () => {
    // The YOLO rules first (spec 063): null there is none, and lifts the number. A runtime with none leaves the workload's.
    const ruled = capOf(seat.work()?.yolo?.rules, 'keptCurrent')
    if (ruled !== undefined) return ruled
    const kept = (seat.work()?.workload as { reviewsPerProject?: unknown } | undefined)?.reviewsPerProject
    return Number.isInteger(kept) && (kept as number) >= 1 ? (kept as number) : undefined
  }
  /** Whether Hobkin's agent works on a change again: its item is back in the queue or running. */
  const backAtWork = (target: Extract<ReviewTarget, { kind: 'change' }>) => {
    const item = readItems(seat.data(), target.slug).find((entry) => entry.id === target.item)
    return item != null && WORKING.includes(item.state)
  }
  /**
   * A finished change's newest review carried to the commit its branch moved to, when it still holds there: in the
   * review's checkout, with the change's tests run once and no model asked (spec 058). Only a live host carries.
   * Where the project's checks are not all run again, each of the change's test files CI's jobs passed at the new
   * commit, read through the change's pull request, is not run again (spec 098).
   */
  const carry = assessments
    ? async (target: Extract<ReviewTarget, { kind: 'change' }>, head: string) => {
        const repo = repoOf(target.slug)
        if (!repo) return { carried: false as const, why: `Hobkin knows no folder for the project ${target.slug}.` }
        const data = dataNow()
        const linked = targetOfReviewId(find(target.slug, target.item)?.pr ?? '')
        return carryReview({
          root: seat.root,
          store,
          inTree: (into, from, at, use, base) => assessments.inTree(into, from, at, use, undefined, base),
          target,
          repo,
          into: await intoOf(repo),
          head,
          scan: (base, at) => scanVicinity({ repo, base, head: at }),
          checks: data ? reviewChecks(data, target.slug) : 'again',
          // Which test files CI passed there is what its jobs' logs name, so they are read; only asked when checks are not all run again.
          ...(linked?.kind === 'pull' ? { hostedAt: (at: string) => pullChecks({ target: linked, head: at, gh: seat.gh, apiOf: hosts.apiOf, github: githubClient?.api, ...(githubClient ? { githubClient } : {}), priority: 'background' }) } : {}),
        })
      }
    : undefined
  /** Whether Hobkin closed a change without a merge or merged it, or no longer has it: its items say so. */
  const closed = (target: Extract<ReviewTarget, { kind: 'change' }>) => {
    const item = readItems(seat.data(), target.slug).find((entry) => entry.id === target.item)
    return !item || CLOSED.includes(item.state)
  }
  // The review at each change's commit stays whole, and one in use is left; `reviews` is made below, before any run.
  if (seat.live) keepCleaning(seat, { headOf: (target) => (target.kind === 'change' ? (find(target.slug, target.item)?.head ?? null) : null), readRecently: (target) => reviews.inUse(target, READ_KEPT_MS) })
  const localChange = changeSource({
    find, repoOf, baseOf: knownDefaultBranch,
    ...(seat.live ? { vicinity: (repo: string, base: string, head: string) => scanVicinity({ repo, base, head }) } : {}),
  })
  const pull = seat.gh
    ? pullSource({
        gh: seat.gh,
        github: githubClient?.api,
        // A pull request on a code host the home names is read through that host, and checked out only where it allows.
        apiOf: hosts.apiOf,
        canCheckOut: hosts.checksOut,
        whoIsMe: hosts.whoIsMe,
        ...(checkout ? { checkout } : {}),
        // The call-graph scan runs only where reviews are real, never for the scripted host.
        ...(assessments ? { vicinity: pullVicinity(assessments) } : {}),
      })
    : samplePullSource()
  // A published change merges on its host. The local branch can still point at a previous version.
  const changeHead = async (target: ReviewTarget, options?: SourceReadOptions) => {
    const change = target.kind === 'change' ? find(target.slug, target.item) : null
    if (!change?.pr) return localChange.head(target, options)
    const linked = targetOfReviewId(change.pr)
    if (!checkout || linked?.kind !== 'pull') throw new Unavailable(`Cannot verify the head of ${change.pr}.`)
    const head = await pull.head(linked, options)
    if (!head || !/^[0-9a-f]{40}$/.test(head)) throw new Unavailable(`No open pull request head was found at ${change.pr}.`)
    const repo = repoOf(change.slug)
    if (!repo) throw new Unavailable(`No repository folder for ${change.slug}.`)
    const available = await gitIn(repo, 'cat-file', '-e', `${head}^{commit}`).then(() => true, () => false)
    if (!available) {
      if (!hosts.checksOut(linked)) throw new Unavailable(`Commit ${head.slice(0, 7)} is missing and checkout is disabled.`)
      await checkout.repoFor(linked, head)
    }
    return head
  }
  const reviews: Reviews = new Reviews({
    explicitMerge,
    ...(assessments ? { assessments } : {}),
    // Off for now: a check found reviews carried when they should have been built again (spec 058, S2).
    ...(CARRIES_REVIEWS && carry ? { carry } : {}),
    keepCurrent,
    ratingTries: () => triesOf(seat.work()?.yolo?.rules),
    // A finished review's ratings go to Hobkin through its one door, so YOLO mode reads the numbers the user sees (spec 063).
    graded: (target, head, needs) => void sendGrade(target, head, needs),
    backAtWork,
    finishedAt: finishTimes(repoOf, { data: seat.data, ...(seat.log ? { log: seat.log } : {}) }),
    closed,
    describe,
    landing,
    ownPull,
    // Only a live host sends Hobkin's agent back to a change its AI review found risky, as only a live host reviews.
    ...(seat.live ? { ownWork } : {}),
    candidateGap: async (target, head) => {
      const change = find(target.slug, target.item)
      if (change?.pr) return null // The commit on the host is authoritative for an open PR.
      const repo = repoOf(target.slug)
      if (!repo || !change?.branch) return 'The review needs a local checkout and a committed branch. Refresh the change before approving it.'
      return reviewBranchGap(repo, change.branch, head)
    },
    // planned() already read the live commit. Check its destination once per preview or confirmation.
    merging: async (target, { reviewed, current, pr }) => {
      const repo = repoOf(target.slug)
      if (!repo) throw new Error(`Hobkin knows no folder for the project ${target.slug}.`)
      return mergePlan({ repo, into: await intoOf(repo), reviewed, current, pr })
    },
    onReady: ({ target, review, at }) => void tell?.({ id: reviewIdOf(target), kind: target.kind, title: review.change.title, project: review.change.project, head: review.change.head, at }),
    ...(seat.live ? { readyNoticeIds: readyReviewIds(noticeOptions), onNoticeMerged: mergedReviewTeller(noticeOptions) } : {}),
    ...(seat.merged
      ? {
          // What closed or merged on a named host is told by its page, never by a repository and number GitHub could also have.
          onMerged: (target: ReviewTarget) =>
            seat.merged!(target.kind === 'pull' ? (target.host ? { url: pullUrl(target) ?? undefined } : { repo: `${target.owner}/${target.repo}`, number: target.number }) : { url: find(target.slug, target.item)?.pr ?? undefined }),
        }
      : {}),
    store,
    sources: {
      change: {
        ...localChange,
        head: changeHead,
        async start(target, head, _baseBranch, options) {
          const pr = target.kind === 'change' && find(target.slug, target.item)?.pr
          if (!pr) return localChange.start!(target, head, undefined, options)
          const linked = targetOfReviewId(pr)
          if (!seat.gh || linked?.kind !== 'pull' || await pull.head(linked, options) !== head) return null
          return await pull.start?.(linked, head, undefined, options) ?? null
        },
      },
      pull,
    },
    work: seat.app,
    projectRepository,
    learning,
    // A finished change's commit is on its card already. A pull request's is asked of GitHub when its review is open.
    head: (target) => (target.kind === 'change' ? (find(target.slug, target.item)?.head ?? null) : null),
    card: (slug, item) => {
      const change = find(slug, item)
      // Hobkin's scores as ratings travel beside the card's words (`HobkinScoring` in host/src/work.ts).
      const hobkinNeeds = readNeeds((change?.scoring as { needs?: unknown } | null | undefined)?.needs) ?? null
      return change && { landing: change.landing, yes: change.yes, branch: change.branch, pr: change.pr, scores: change.scoring ?? null, hobkinNeeds, stack: change.stack ?? null, code: codeOf({ behind: change.behind, conflict: change.conflict, base: intoNow(slug) }) }
    },
    // Only a live host posts to GitHub or opens a pull request, and only for a verdict the user confirmed.
    ...(seat.live && seat.gh ? { gh: seat.gh, githubApi: githubClient?.api, ...(githubClient ? { githubClient } : {}), followPullFallbackMs: 15 * 60_000, publish: gitPublisher({ repoOf, baseOf: defaultBranch, gh: seat.gh, prModeOf: (slug) => {
      const prMode = readProject(seat.data(), slug)?.prMode
      return prMode === 'draft' || prMode === 'published' ? prMode : 'off'
    } }) } : {}),
    // The user's words have their grammar fixed on the quick tier before a pull request gets them. The scripted host asks no model.
    ...(seat.live ? { grammar: quickGrammar(seat) } : {}),
    // An agent on the mid tier places comments on the lines they are about before a pull request gets them.
    ...(seat.live ? { placement: midPlacement(seat) } : {}),
    // Verdicts on a named code host's pull request go through that host, from a live host only, as GitHub's do, and so
    // does the read of a pull request's check runs, for what its CI says.
    ...(seat.live ? { ciStatus: (_target: ReviewTarget, head: string, pullTarget: PullTarget | null, priority?: 'interactive' | 'background') => pullTarget ? readCiStatus({ target: pullTarget, head, gh: seat.gh, apiOf: hosts.apiOf, github: githubClient?.api, ...(githubClient ? { githubClient } : {}), priority: priority ?? 'interactive' }) : Promise.resolve(unavailableCi(head)) } : {}),
    ...(seat.live && seat.gh ? { apiOf: hosts.apiOf, pullChecks: (target: PullTarget, head: string, priority?: 'interactive' | 'background') => pullChecks({ target, head, gh: seat.gh, apiOf: hosts.apiOf, github: githubClient?.api, ...(githubClient ? { githubClient } : {}), priority: priority ?? 'background' }) } : {}),
    checksOut: hosts.checksOut,
    namedHosts: hosts.named,
    peopleOf: hosts.peopleOf,
    // How a named host merges and deletes a branch, its own way, as its code host file says (entry 26).
    hostWays: (target: PullTarget) => {
      const host = target.host ? hosts.hostOf(target.host) : undefined
      if (!host || !checkout) return null
      return { merge: host.merge, mergeBy: host.mergeBy ?? null, emails: hosts.emails(), deleteBranch: (branch: string, sha: string) => checkout.deleteBranch(target, branch, sha) }
    },
    ...(seat.backgroundMerge
      ? {
          backgroundMerge: {
            ...seat.backgroundMerge,
            folderOf: async (target: ReviewTarget, head: string) => {
              if (target.kind === 'change') return repoOf(target.slug)
              if (!checkout || !hosts.checksOut(target)) return null
              return checkout.repoFor(target, head).catch(() => null)
            },
          },
        }
      : {}),
    log: seat.log,
  })
  /** A pull request's named code host, and how the stack agent fetches its head from there by hand. Nothing for GitHub's. */
  const hostOfPull = (pull: PullTarget, branch: string | null) => {
    if (!pull.host) return {}
    const named = hosts.hostOf(pull.host)
    return { host: pull.host, fetch: named ? pullHeadFetch(named, pull, branch) : null }
  }
  stackFacts.set(reviews, async (id) => {
    const target = targetOfReviewId(id)
    if (!target) throw new Unavailable(`There is no review named ${id}.`)
    const status = reviews.status(id)
    const merged = status.landing?.state === 'merged' || store.landedAt(target) != null
    const built = store.latest(target)?.review.change
    if (target.kind === 'change') {
      const change = find(target.slug, target.item)
      const title = change?.title ?? built?.title
      if (!title && !merged) throw new Unavailable(`Hobkin has no finished change ${target.slug}/${target.item} to split.`)
      const opened = change?.pr ? targetOfReviewId(change.pr) : null
      return {
        title: title ?? target.item,
        repository: change?.project ?? target.slug,
        folder: repoOf(target.slug),
        merged,
        start: status.startsAt ?? built?.base ?? null,
        head: status.head ?? change?.head ?? built?.head ?? null,
        branch: change?.branch ?? built?.branch ?? null,
        kind: 'own',
        project: target.slug,
        ...(change?.pr && opened?.kind === 'pull' ? { pull: { number: opened.number, address: change.pr, author: null, ...hostOfPull(opened, change.branch ?? null) } } : {}),
      }
    }
    const head = status.head ?? built?.head ?? null
    if (!built && !merged) throw new Unavailable('This pull request has not been read yet, so Hobkin does not know its change. Prepare its review first.')
    const folder = head && checkout ? await checkout.repoFor(target, head).catch(() => null) : null
    return {
      title: built?.title ?? `#${target.number}`,
      repository: `${target.owner}/${target.repo}`,
      folder,
      merged,
      start: status.startsAt ?? built?.base ?? null,
      head,
      branch: built?.branch ?? null,
      kind: status.owner?.mine ? 'mine' : 'other',
      pull: { number: target.number, address: pullUrl(target) ?? `${target.owner}/${target.repo}#${target.number}`, author: status.owner?.author ?? null, ...hostOfPull(target, built?.branch ?? null) },
    }
  })
  refreshFacts.set(reviews, async (id) => {
    const { title, repository, folder, merged, branch, kind, pull } = await stackFacts.get(reviews)!(id)
    return { title, repository, folder, merged, branch, kind, ...(pull ? { pull } : {}), code: reviews.status(id).code ?? codeOf({}) }
  })
  if (assessments) {
    pullGrades.set(reviews, async (work) => {
      const pending: Promise<unknown>[] = []
      for (const change of finishedIn(work)) {
        if (!change.pr || !change.head || !FULL_SHA.test(change.head)) continue
        const linked = targetOfReviewId(change.pr)
        if (linked?.kind !== 'pull') continue
        const changeTarget: ChangeTarget = { kind: 'change', slug: change.slug, item: change.item }
        if (assessments.needsOf(changeTarget, change.head)) continue
        const needs = assessments.needsOf(linked, change.head)
        if (!needs || needs.head !== change.head) continue
        // Skip only when already rated natively and the PR assessment has no fresher monitoring update to forward.
        if (alreadyRated(change) && needs.monitoring !== 'given') continue
        const base = assessments.status(linked, change.head).summary?.range?.base ?? needs.base
        if (!base || !FULL_SHA.test(base)) continue
        pending.push(sendGrade(changeTarget, change.head, { ...needs, base }))
      }
      await Promise.all(pending)
    })
  }
  return reviews
}

/**
 * What Hobkin's readiness record says of the monitoring and the way back of a change's project, in the lines its Reviewer is
 * handed, or undefined when Hobkin has no record of it, as for an unrelated pull request. Work-linked pull requests resolve
 * to their Work change so their visibility is rated with project monitoring from the start. One that cannot be read is no
 * monitoring known, and the log says why.
 */
function projectMonitoring(
  seat: { data: () => string; log?: (line: string) => void },
  target: ReviewTarget,
  resolveTarget?: (target: ReviewTarget) => ChangeTarget | null,
): string[] | undefined {
  const resolved = target.kind === 'change' ? target : (resolveTarget?.(target) ?? null)
  if (!resolved) return undefined
  const { slug, item } = resolved
  try {
    return monitoringLines(readinessOf(seat.data(), slug), partWords, item)
  } catch (error) {
    seat.log?.(`Change review of ${slug}: its monitoring could not be read, so none is handed in: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

/** How soon after the host starts the reviews are first cleaned up, and how often after that. */
const CLEAN_FIRST_MS = 60_000
/** While true, the scheduled cleaning only says in the log what it would remove. */
export const CLEAN_LOOKS_ONLY = false
/**
 * While false, a review whose change moved is never carried to the new commit: it is built again, or waits its turn.
 * It is off because a change can reach a file by a path no import can follow (a built path, an alias, a rename), so
 * no check proves the old review still holds; see "Open questions" in `_specs/058-review-turns-and-ratings/spec.md`.
 */
const CARRIES_REVIEWS = false
const CLEAN_EVERY_MS = 24 * 60 * 60 * 1000

/** The one cleaning schedule of each home, kept on globalThis so a host that reloads its code keeps one, not two. */
const cleaning = ((globalThis as { __hobkinReviewCleaning?: Map<string, { first: NodeJS.Timeout; every: NodeJS.Timeout; guard?: { running: boolean } }> }).__hobkinReviewCleaning ??= new Map())

/** The last state written for each item. Read each project's log once per cleanup, off the host's main I/O path. */
async function itemStatesForCleaning(data: string, slug: string) {
  const items = new Map<string, string>()
  const file = await open(paths(data, slug).items, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return items
  try {
    if (!(await file.stat()).isFile()) throw Error('Expected a plain Work item log')
    for await (const line of file.readLines()) {
      if (!line.trim()) continue
      const entry = JSON.parse(line) as { id?: string; state?: string }
      if (entry.id && typeof entry.state === 'string') items.set(entry.id, entry.state)
      else if (entry.id && !items.has(entry.id)) items.set(entry.id, '')
    }
  } finally { await file.close() }
  return items
}

/**
 * Cleans up the home's reviews a minute after the host starts and once a day after (spec 058, A9), saying in the log
 * what each run removed. A run that fails says why and removes nothing more: reviews go on as they are.
 */
function keepCleaning(
  seat: { root: string; data: () => string; log?: (line: string) => void },
  { headOf, readRecently }: Pick<CleanUp, 'headOf' | 'readRecently'>,
) {
  const guard = cleaning.get(seat.root)?.guard ?? { running: false }
  const run = async () => {
    if (guard.running) return
    guard.running = true
    try {
      const data = seat.data()
      const items = new Map<string, ReturnType<typeof itemStatesForCleaning>>()
      const named = await cleanUp({
        root: seat.root,
        now: Date.now(),
        closed: async target => {
          if (target.kind !== 'change') return false
          if (!items.has(target.slug)) items.set(target.slug, itemStatesForCleaning(data, target.slug))
          const state = (await items.get(target.slug)!).get(target.item)
          return state === undefined || CLOSED.some(closed => closed === state)
        },
        ...(headOf ? { headOf } : {}),
        ...(readRecently ? { readRecently } : {}),
        ...(seat.log ? { say: seat.log } : {}),
        look: CLEAN_LOOKS_ONLY,
      })
      if (named.length) seat.log?.(`Reviews: cleaning up ${CLEAN_LOOKS_ONLY ? 'would remove' : 'removed'} ${named.length} files the home no longer needs: ${named.join(', ')}`)
    } catch (error) {
      seat.log?.(`Reviews: cleaning up failed, so nothing more was removed: ${error instanceof Error ? error.message : String(error)}`)
    } finally { guard.running = false }
  }
  const kept = cleaning.get(seat.root)
  if (kept) {
    clearTimeout(kept.first)
    clearInterval(kept.every)
  }
  const first = setTimeout(run, CLEAN_FIRST_MS)
  const every = setInterval(run, CLEAN_EVERY_MS)
  first.unref()
  every.unref()
  cleaning.set(seat.root, { first, every, guard })
}

/** The states Hobkin files a finished change under (`FINISHED` in Hobkin's `src/cli/work/metrics.mjs`). */
const FINISHED_STATES = ['branch', 'pr']

/**
 * When Hobkin finished each item of a project: the time of its last arrival among the finished changes, from the
 * project's item log, as Hobkin's own metrics count it. A write after that, such as a note or a score, does not move
 * it. Read again only when the log changed.
 */
function itemFinishes(data: () => string) {
  const kept = new Map<string, { stamp: string; finishes: Map<string, string> }>()
  return (slug: string, item: string): string | null => {
    const file = paths(data(), slug).items
    const stat = statSync(file, { throwIfNoEntry: false })
    if (!stat) return null
    const stamp = `${stat.mtimeMs}:${stat.size}`
    let known = kept.get(slug)
    if (known?.stamp !== stamp) {
      const states = new Map<string, unknown>()
      const finishes = new Map<string, string>()
      for (const text of readFileSync(file, 'utf8').split('\n')) {
        let line: Record<string, unknown>
        try {
          line = JSON.parse(text) as Record<string, unknown>
        } catch {
          continue
        }
        if (typeof line.id !== 'string' || !('state' in line)) continue
        const time = typeof line.updatedAt === 'string' ? line.updatedAt : line.at
        const arrived = FINISHED_STATES.includes(line.state as string) && !FINISHED_STATES.includes(states.get(line.id) as string)
        if (arrived && typeof time === 'string' && Number.isFinite(Date.parse(time))) finishes.set(line.id, time)
        states.set(line.id, line.state)
      }
      known = { stamp, finishes }
      kept.set(slug, known)
    }
    return known.finishes.get(item) ?? null
  }
}

/**
 * When each change finished, for its line's clock: when Hobkin finished it, as its items say. Without that, when its
 * head commit was committed, as git says: an amended or rebased commit is new then, and a time after now is no clock.
 * Each commit is read once, in the background, and kept; until a time is known the line goes by Hobkin's own time.
 */
export function finishTimes(repoOf: (slug: string) => string | null, { data, now = Date.now, log }: { data?: () => string; now?: () => number; log?: (line: string) => void } = {}) {
  const known = new Map<string, string | null>()
  const finishes = data ? itemFinishes(data) : () => null
  const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
  return (target: Extract<ReviewTarget, { kind: 'change' }>, head: string | null): string | null => {
    try {
      const finished = finishes(target.slug, target.item)
      if (finished) return finished
    } catch (error) {
      log?.(`Reviews: when Hobkin finished ${target.slug} ${target.item} could not be read from its items: ${said(error)}`)
    }
    if (!head) return null
    const key = `${target.slug}\n${head}`
    if (known.has(key)) return known.get(key) ?? null
    known.set(key, null)
    const repo = repoOf(target.slug)
    if (repo) {
      gitIn(repo, 'log', '-1', '--format=%cI', head).then(
        (at) => known.set(key, Number.isFinite(Date.parse(at)) && Date.parse(at) <= now() ? at : null),
        (error: unknown) => log?.(`Reviews: when ${target.slug} ${head.slice(0, 7)} was committed could not be read, so its line goes by Hobkin's time: ${said(error)}`),
      )
    }
    return null
  }
}

/** The quick tier, as the grammar check asks it: the model the blind check runs on. */
function quickGrammar(seat: Pick<ReviewSeat, 'root' | 'data' | 'runtime' | 'onAgentRequestFailure'>): GrammarAsk {
  const quick = piModelRunner({ root: seat.root, data: seat.data, runtime: seat.runtime, onAgentRequestFailure: seat.onAgentRequestFailure })
  return ({ system, prompt, signal }) => quick({ pass: 'checker', system, prompt, signal })
}

/** The mid tier, with no tools, for placing a review's comments on the lines they are about (`comment-places.ts`). */
function midPlacement(seat: Pick<ReviewSeat, 'root' | 'data' | 'runtime' | 'onAgentRequestFailure'>): PlaceAsk {
  const mid = piModelRunner({ root: seat.root, data: seat.data, runtime: seat.runtime, onAgentRequestFailure: seat.onAgentRequestFailure })
  return ({ system, prompt, signal }) => mid({ pass: 'brief', system, prompt, signal })
}

/**
 * A pull request's life cycle: scanned in its review checkout, at its head, while no change review uses that checkout,
 * so callers are read as the pull request has them.
 */
export function pullVicinity(assessments: Assessments, run?: ScanRun): (target: PullTarget, repo: string, base: string, head: string, say?: Say) => Promise<Vicinity> {
  return (target, repo, base, head, say) =>
    assessments.inTree(
      target,
      repo,
      head,
      (tree) => {
        say?.('Mapping the callers and callees.')
        return scanVicinity({ repo: tree, base, head, ...(run ? { run } : {}) })
      },
      say,
      base,
    )
}

/** The open pull requests the app knows: the user's own, and those waiting for the user's review. Made-up ones say `sample`. */
export interface KnownPulls {
  mine: readonly PullRequest[]
  waiting: readonly PullRequest[]
  sample: boolean
}

function pullId(url: string | null): string | null {
  const target = url && targetOfReviewId(url)
  return target && target.kind === 'pull' ? reviewIdOf(target) : null
}

const FULL_SHA = /^[0-9a-f]{40}$/

const botUpdate = (author?: string | null, branch?: string | null) =>
  /(?:\[bot\]$|^app\/|^(?:dependabot|renovate)$)/i.test(author ?? '') || /^(?:dependabot|renovate)\//i.test(branch ?? '')

function alreadyRated(change: FinishedChange): boolean {
  const scoring = change.scoring as (ChangeScores & { needs?: unknown }) | null | undefined
  return Boolean(
    change.head
    && scoring
    && !scoring.stale
    && scoring.head === change.head
    && FULL_SHA.test(scoring.base ?? '')
    && !scoring.needs,
  )
}

/**
 * The background observes finished changes for existing grades and risky results. An opted-in YOLO candidate is
 * admitted at the exact commit the survey approved; when `workload.reviewOnFinish` is on (and work mode is active),
 * other unrated, non-conflicted finished Work changes are admitted at their commit too. Drafts and bot updates are
 * skipped. Separately, the workload may select open pull requests: the user's own, those waiting for the user's
 * review, both, or none, as the code host last listed them, each watched by when it last changed there. A pull
 * request a finished change opened is that change's review, and made-up data is never reviewed. Any other pull
 * request is reviewed once the user asks ("Start AI review", spec 032).
 */
export function toPrepare(work: WorkState | null, known: KnownPulls | null = null, { pulls = 'none' }: { pulls?: ReviewPulls } = {}): Watched[] {
  const finished = finishedIn(work)
  const yolo = work?.yolo
  const candidates = new Map<string, string>()
  if (yolo?.on && !yolo.waits) {
    for (const project of yolo.projects) {
      if (!project.on) continue
      for (const change of project.changes ?? []) {
        // A project still getting ready has only its own readiness work rated: that work is what makes it ready.
        if (change.reviewHead && (project.ready || change.readiness)) candidates.set(`${project.slug}:${change.item}`, change.reviewHead)
      }
    }
  }
  const reviewOnFinish = work?.workload?.reviewOnFinish === true && work.enabled !== false && !yolo?.waits
    && work.holding?.kind !== 'paused' && work.holding?.kind !== 'off'
  const pausedProjects = new Set((work?.projects ?? []).filter((project) => project.paused).map((project) => project.slug))
  const blockedPulls = new Set((known && !known.sample ? [...known.mine, ...known.waiting] : [])
    .filter((pull) => pull.draft || botUpdate(pull.author, pull.headBranch)).map((pull) => pullId(pull.url)))
  // In Work's order, with what each repository's line weighs (spec 058).
  const changes = finished.map((change) => {
    const head = change.head && FULL_SHA.test(change.head) ? change.head : null
    const eligible = Boolean(head && !botUpdate(null, change.branch) && !(change.pr && blockedPulls.has(pullId(change.pr))))
    const yoloAdmitted = eligible && candidates.get(`${change.slug}:${change.item}`) === head
    const finishAdmitted = eligible && reviewOnFinish && !pausedProjects.has(change.slug) && change.conflict !== true && !alreadyRated(change)
    return {
      id: reviewIdOf({ kind: 'change', slug: change.slug, item: change.item }),
      head: change.head,
      reviewHead: yoloAdmitted || finishAdmitted ? head : null,
      ...(yoloAdmitted ? { yolo: true } : {}),
      project: change.project,
      grade: change.grade,
      conflict: change.conflict,
      ...(change.at ? { at: change.at } : {}),
    }
  })
  if (pulls === 'none' || !known || known.sample) return changes
  const openedByChanges = new Set(finished.map((change) => pullId(change.pr)))
  const mine = pulls === 'mine' || pulls === 'both' ? known.mine : []
  const waitingForTheUser = pulls === 'waiting' || pulls === 'both' ? known.waiting : []
  const watched = new Map<string, Watched>()
  for (const pull of [...mine, ...waitingForTheUser]) {
    const id = pullId(pull.url)
    if (!id || blockedPulls.has(id) || openedByChanges.has(id)) continue
    // At the commit GitHub says it is at, which its place in the line goes by; an older list does not say.
    if (!watched.has(id)) {
      const { updatedAt, head, openedAt, pushedAt } = pull
      watched.set(id, { id, updatedAt, ...(head ? { head } : {}), ...(openedAt ? { openedAt } : {}), ...(pushedAt ? { pushedAt } : {}) })
    }
  }
  return [...changes, ...watched.values()]
}

type ReviewCommand = 'review.again' | 'review.open' | 'review.prepare' | 'review.status' | 'review.list' | 'review.codeHosts' | 'review.people' | 'review.remove' | 'review.stop' | 'review.get' | 'review.file' | 'review.notes' | 'review.map' | 'review.code' | 'review.show' | 'review.show-code' | 'review.note' | 'review.preview' | 'review.verdict' | 'review.place-comment'

function reviewLink(id: string): string {
  const target = targetOfReviewId(id)
  if (!target) throw new Unavailable('That is not a review id.')
  return `[Open review](#review/${reviewIdOf(target)})`
}

/**
 * The review commands, as the window runs them or as Hobkin's agent does (`from`). Only the window's Review now is the
 * user's own and goes outside the line; Hobkin's agent asks as the background does, in the line and the day's number.
 */
export function reviewHandlers(reviews: Reviews, from: 'window' | 'hobkin' = 'window', pulls: () => KnownPulls | null = () => null): Pick<HostHandlers, ReviewCommand> {
  return {
    // Asked for by the window or by Hobkin, as against what the background prepares by itself. The code look asks for the
    // graph alone, with changeReview: false (spec 071).
    'review.prepare': ({ id, refresh, changeReview }) => refresh && from === 'window'
      ? reviews.refresh(id, changeReview)
      : reviews.prepare(id, { refresh, changeReview, asked: true, ...(from === 'hobkin' ? { byAgent: true } : {}) }),
    'review.again': async ({ id, head }) => {
      const link = reviewLink(id)
      const status = await reviews.refresh(id, true, from === 'hobkin', head ? { head } : undefined)
      return { ...status, link }
    },
    'review.open': ({ id }) => ({ link: reviewLink(id) }),
    'review.list': () => withRequests(reviews.list(), pulls()),
    'review.codeHosts': () => ({ hosts: reviews.codeHosts() }),
    'review.people': ({ id }) => reviews.people(id),
    'review.remove': ({ id }) => reviews.remove(id),
    'review.stop': ({ id, mergeHead }) => mergeHead ? reviews.skipForMerge(id, mergeHead) : reviews.stop(id),
    'review.status': async ({ id, exactHead }) => {
      if(exactHead){if(from!=='window')throw new Unavailable('Exact prepared review is a window read.'); return reviews.exactStatus(id,exactHead)}
      // Never return a saved comparison as current before checking the intended range.
      await reviews.lookAgain(id)
      return reviews.status(id)
    },
    'review.get': ({ id, exactHead }) => {if(exactHead&&from!=='window')throw new Unavailable('Exact prepared review is a window read.');return reviews.get(id,exactHead)},
    'review.file': ({ id, fileId, exactHead, snapshot }) => reviews.file(id, fileId, exactHead, snapshot),
    'review.notes': ({ id, exactHead, snapshot, layer, entries, draft }) => {
      if(from!=='window')throw new Unavailable('User review note saves require the mounted window.')
      reviews.saveNotes(id, { entries, draft }, exactHead, snapshot, layer)
      return { ok: true }
    },
    'review.map': ({ id }) => reviewMap(reviews, id),
    'review.code': ({ id, node }) => reviewCode(reviews, id, node),
    'review.show': ({ id, step, node }) => reviews.show(id, { step, node }),
    'review.show-code': ({ id, ...place }) => reviews.showCode(id, place),
    'review.note': ({ id, ...note }) => ({ id: reviews.note(id, note).id }),
    // A comment the user just kept, placed on the line it is about in tidied words; only the window asks, as it spends a model call.
    'review.place-comment': ({ id, note }) => reviews.placeComment(id, note),
    // `head` is the commit of the review on the user's screen: a verdict never acts on another one. `exact` holds it to that commit alone.
    'review.preview': ({ id, verdict, summary, head, exact, suggestionIds }) => reviews.preview(id, verdict, summary, head, exact === true, suggestionIds),
    'review.verdict': ({ id, verdict, summary, confirm, head, exact, keepEditsOn, suggestionIds }) => reviews.verdict(id, verdict, summary, confirm, head, exact === true, { keepEditsOn, suggestionIds }),
  }
}
