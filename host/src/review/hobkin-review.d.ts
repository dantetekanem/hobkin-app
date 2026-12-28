/**
 * The parts of Hobkin's work store the review reads, typed here because Hobkin ships plain JavaScript.
 * They merge with the declarations in `host/src/hobkin-work.d.ts`. Hobkin stays the owner of all of it.
 */

declare module 'hobkin/src/cli/work/refresh.mjs' {
  export const REFRESH_HANDED_OFF: string
}

declare module 'hobkin/src/cli/work/store.mjs' {
  /** A project as Hobkin keeps it. `path` is the folder it was chosen from, when it was chosen from one. */
  export function readProject(root: string, slug: string): { slug: string; name?: string; path?: string; [key: string]: unknown } | null
  /** Every project Hobkin keeps, each as `readProject` gives it. */
  export function readProjects(root: string): { slug: string; name?: string; path?: string; [key: string]: unknown }[]
  /**
   * A project's items as Hobkin keeps them. A merged one has `mergedAt` and, unless it shipped Hobkin itself, `landed`
   * with the commit it landed as; a requested update has `refreshForReview` while Work is running.
   */
  export function readItems(
    root: string,
    slug: string,
  ): { id: string; state: string; title?: string; mergedAt?: string | null; landed?: { sha?: string | null; at?: string | null } | null; refreshForReview?: { at?: string } | null; withMainAgent?: { at?: string; until?: string; doing?: string } | null; [key: string]: unknown }[]
  /** Where Hobkin keeps a project's files. `clone` is its own copy of the repository, for a project that has no folder. */
  export const paths: (root: string, slug: string) => { directory: string; clone: string; [key: string]: string }
}

declare module 'hobkin/src/cli/client-notices.mjs' {
  /**
   * Saves a line Hobkin posts in Chat as its own notice, with no model turn. `key` names the news, so posting it again
   * adds nothing; `review` names the review it is about. Answers whether it was new. Throws on a bad key or an empty line.
   */
  export function readyReviewNoticeIds(root: string): string[]
  export function markReviewNoticesMerged(root: string, review: string): boolean
  export function postClientNotice(root: string, notice: { key: string; line: string; tone?: 'critical' | 'blocked' | 'useful' | 'quiet'; review?: string }, now?: number): boolean
}

declare module 'hobkin/src/cli/work/tree.mjs' {
  /** The branch everything starts from, read from what is already in the repository, with no network. */
  export function knownDefaultBranch(repo: string): Promise<string>
  export function reviewBranchGap(repo: string, branch: string, head: string): Promise<string | null>
  export function localEditsPlan(repo: string, base: string, tip: string, head: string, target: string): Promise<{ branch: string; key: string } | null>
  export function defaultBranch(repo: string): Promise<string>
}

declare module 'hobkin/src/cli/work/proofs.mjs' {
  /** A run as `hobkin proof check` wrote its `result.json`, without its state graph. */
  export interface StoredProofRun {
    id: string
    project?: string
    item?: string
    spec: string
    head?: string
    cfg?: string
    cfgHash?: string
    checkedHead?: string
    specHash?: string
    outcome: 'holds' | 'broken' | 'error' | 'stopped'
    stats?: { distinct?: number; depth?: number }
    rules?: { name: string; kind: 'invariant' | 'property' | 'deadlock'; status: string; words?: string }[]
    actions?: { name: string; count?: number }[]
    broken?: string
    traceLength?: number
    message?: string
    [key: string]: unknown
  }
  /** Every run that ended in Hobkin's home, newest first. */
  export function readRuns(root: string): StoredProofRun[]
  /** The specs at a commit that model a changed file or that it edits, with the changed files each names in `\* models:` (`covers`). */
  export function modeledFiles(text: string): string[]
  export function modelsAt(repo: string, head: string, changed?: readonly string[]): Promise<{ spec: string; sha256: string; cfgHash?: string; changed: boolean; covers: string[] }[]>
  /** What the runs say of each spec at that head, matched to the spec as committed there: a broken run first, then one that counts. */
  export function modelFacts(
    runs: readonly StoredProofRun[],
    change: { slug: string; head: string; specs: readonly { spec: string; sha256: string; changed?: boolean }[] },
  ): { spec: string; state: 'holds' | 'broken' | 'unproven' | 'unchecked'; run?: string; why?: string; line?: string; changed?: boolean }[]
}

declare module 'hobkin/src/cli/work/controls.mjs' {
  /** Why work mode starts nothing on a project now, in Hobkin's words: "work mode is off", "shop is paused". Null while it runs. */
  export function whyProjectWaits(root: string, project: { slug: string; name?: string; [key: string]: unknown }, now?: number): string | null
}

declare module 'hobkin/src/cli/work/classified.mjs' {
  /** Hobkin's five questions, in the order a card says them. */
  export const CRITERIA: readonly ('coverage' | 'proof' | 'safety' | 'visibility' | 'rollback')[]
  /** The average of the five, cut to one decimal and never rounded up. Every one of the five must be there. */
  export function generalRate(scores: Record<'coverage' | 'proof' | 'safety' | 'visibility' | 'rollback', { score: number }>): number
  /** The scores that hold a change whatever its average, each with what it needed. Every one of the five must be there. */
  export function brokenFloors(scores: Record<'coverage' | 'proof' | 'safety' | 'visibility' | 'rollback', { score: number }>): { criterion: 'coverage' | 'proof' | 'safety' | 'visibility' | 'rollback'; score: number; needs: number }[]
}

declare module 'hobkin/src/cli/work/yolo.mjs' {
  /**
   * A project's readiness for YOLO mode as its last record, its readiness work and Hobkin's own checks say: each part with its state and line.
   * `recorded` marks one a readiness run recorded, `notApplicable` one the project has no use for, and `item` is the one whose change sets it
   * up. `at` is null before any record.
   */
  export function readinessOf(root: string, slug: string): {
    ready: boolean
    needs: string[]
    parts: Record<string, { state: string; line?: string; recorded?: boolean; notApplicable?: boolean; item?: string; [key: string]: unknown }>
    at: string | null
    item: string | null
  }
}

declare module 'hobkin/src/cli/work/yolo-parts.mjs' {
  /** Each readiness part in the words Hobkin shows it by: "Error tracking", "Rollback". */
  export const partWords: Record<string, string>
}

declare module 'hobkin/src/cli/work/build-settings.mjs' {
  /**
   * Whether a check that already ran for the same content runs again (spec 098): the project's own choice, else Work's,
   * else `again`. A null slug reads Work's.
   */
  export function checksMode(root: string, slug: string | null): 'again' | 'once' | 'hosted'
  /** Sets it, for all of Work or for one project. A null value puts a project back on what all of Work does. Throws for another word or an unknown project. */
  export function setChecks(root: string, value: 'again' | 'once' | 'hosted' | null, where?: { slug?: string | null }): void
}

declare module 'hobkin/src/cli/work/evidence.mjs' {
  /**
   * Keeps one result of a check in a project's ledger, under the git tree it ran on, and gives it back; null for an
   * outcome that is neither `passed` nor `failed`. Throws for a result with no real tree, check name or known source.
   */
  export function recordEvidence(
    root: string,
    slug: string,
    result: { check: string; tree: string; outcome: string; source: 'ci' | 'pool' | 'lane' | 'review' | 'run'; head?: string; by?: string; command?: string; durationMs?: number; url?: string },
    now?: number,
  ): { at: string; check: string; tree: string; outcome: 'passed' | 'failed'; source: string; head?: string; url?: string } | null
  /** Everything known for a tree: the newest result of each source for each check, by check and then source. */
  export function evidenceAt(root: string, slug: string, tree: string): { at: string; check: string; tree: string; outcome: 'passed' | 'failed'; source: string; head?: string; by?: string; command?: string; url?: string; durationMs?: number }[]
  /** What a reader knows of a check on a tree: failed wins over passed, and with neither it is unknown. A `clean` reader takes only what ran in a clean checkout. */
  export function known(root: string, slug: string, asked: { tree: string | null; check: string | readonly string[]; clean?: boolean }): { outcome: 'passed' | 'failed' | 'unknown'; results: { check: string; outcome: 'passed' | 'failed'; source: string }[] }
  /** The tree of a commit in a checkout, or null when it has no such commit. */
  export function treeOf(cwd: string, revision?: string): string | null
}
