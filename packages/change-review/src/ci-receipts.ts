/**
 * Which of a review's test files CI ran at the reviewed commit, and how each went, read from GitHub Actions job logs
 * without trust (spec 087). A runner's own output says it: Bun's file headings with each case's (pass) or (fail),
 * Jest's and Vitest's line for each file, Node's TAP, and the files Minitest's and RSpec's failures name. A job that ran
 * a whole suite, with no file or folder named, and passed speaks for every test file of that runner. A job still running,
 * or one whose output names nothing, says nothing. A file that failed in any job failed. Pure.
 *
 * The user, 2026-12-03: "if the tests run in CI, the review tool should pull to have this informed".
 */

/** One completed job of a workflow run at the reviewed commit: its name, its page, how it ended, and its log. */
export interface CiJobLog {
  name: string
  url: string
  /** GitHub's conclusion: `success`, `failure`, ... Null while it runs. */
  conclusion: string | null
  log: string
}

/** A test file CI ran, how it went, and the job that ran it. */
export interface CiReceipt {
  path: string
  outcome: 'passed' | 'failed'
  job: string
  url: string
}

export type CiRunner = 'script' | 'minitest' | 'rspec'
type Runner = CiRunner

/**
 * What one job's log says, kept small enough to keep beside the review: the test files it names with how each went,
 * as the log writes their paths, and the runners it ran as a whole suite. Read once, when the job is done.
 */
export interface CiJob {
  name: string
  url: string
  conclusion: string | null
  files: { path: string; outcome: 'passed' | 'failed' }[]
  wholeSuites: CiRunner[]
  /**
   * The commit the job's checkout ended on, as GitHub's checkout prints it after `git log -1 --format=%H`. Absent when
   * the log does not show it, such as one whose start was cut off or a job with no checkout (spec 098).
   */
  checkedOut?: string
  /**
   * Whether the job checked out a pull request's merge with its base rather than a commit of its own, and the head and
   * the base that merge joined, where the log names them. Absent for a log read before this was asked.
   */
  merge?: boolean
  mergeHead?: string
  mergeBase?: string
}

/** The most file paths kept from one job's log. */
const MOST_FILES = 2_000

const SCRIPT_TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|[_-]test\.[cm]?[jt]sx?$/
/** The test files each runner runs, by their names. */
const RUNS: Record<Runner, (path: string) => boolean> = {
  script: (path) => SCRIPT_TEST.test(path),
  minitest: (path) => path.endsWith('_test.rb'),
  rspec: (path) => path.endsWith('_spec.rb'),
}

/** A log as its lines: GitHub's time stamps and the terminal's colours taken off. */
function linesOf(log: string): string[] {
  return log
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '').replace(/\u001b\[[\d;]*m/g, ''))
}

/** The commands a job's steps ran, from the `##[group]Run` lines GitHub writes before each step's script. */
function commandsOf(lines: readonly string[]): string[] {
  const commands: string[] = []
  let inRun = false
  for (const line of lines) {
    if (line.startsWith('##[group]Run ')) {
      inRun = true
      commands.push(line.slice('##[group]Run '.length).trim())
    } else if (line.startsWith('##[endgroup]')) inRun = false
    else if (inRun && line.trim()) commands.push(line.trim())
  }
  return commands
}

/** The runners a job ran as a whole suite: a command naming no file, folder or filter. */
function wholeSuites(commands: readonly string[]): Set<Runner> {
  const whole = new Set<Runner>()
  for (const command of commands) {
    if (/^bun\s+test\b/.test(command)) {
      const words = command.split(/\s+/)
      const named = words.slice(2).some((word) => !word.startsWith('-') && !/^\d+$/.test(word))
      if (!named) whole.add('script')
    } else if (/^(?:bundle\s+exec\s+)?(?:bin\/)?rails\s+test$/.test(command)) whole.add('minitest')
    else if (/^(?:bundle\s+exec\s+)?(?:bin\/)?rspec$/.test(command)) whole.add('rspec')
  }
  return whole
}

/** A path in GitHub's runner workspace, `…/work/<repository>/<repository>/<path>`, or `_work` on a runner of one's own. */
const IN_WORKSPACE = /^(?:[A-Za-z]:)?.*?[\\/]_?work[\\/]([^\\/]+)[\\/]\1[\\/](.+)$/

/** Normalizes a test path written by a CI runner log into its repository-relative path. */
export function normalizeCiPath(written: string): string {
  const raw = written.replace(/[:,]$/, '')
  const inWorkspace = IN_WORKSPACE.exec(raw)
  return (inWorkspace ? inWorkspace[2]!.replace(/\\/g, '/') : raw).replace(/^\.\//, '')
}

/**
 * The review's test file a path in a log names: the same path from the repository's top, written as it is or within the
 * runner's workspace. A path that only ends the same, such as one in a package, is another file. With no files given,
 * the path as the log writes it, from the top where it can be told.
 */
function fileNamed(written: string, files: ReadonlySet<string> | null): string | undefined {
  const path = normalizeCiPath(written)
  if (files === null) return path
  return files.has(path) ? path : undefined
}

/** What a log says of each file it names: failed wins over passed. */
function namedOutcomes(lines: readonly string[], files: ReadonlySet<string> | null): Map<string, 'passed' | 'failed'> {
  const outcomes = new Map<string, 'passed' | 'failed'>()
  const say = (file: string | undefined, outcome: 'passed' | 'failed') => {
    if (!file || outcomes.get(file) === 'failed') return
    outcomes.set(file, outcome)
  }
  let heading: string | undefined
  for (const line of lines) {
    const text = line.trim()
    // Bun: a file's heading, then each case.
    const bunHeading = /^(\S+?\.(?:test|spec)\.[cm]?[jt]sx?|\S+?[_-]test\.[cm]?[jt]sx?):$/.exec(text)
    if (bunHeading) {
      heading = fileNamed(bunHeading[1]!, files)
      continue
    }
    // Jest's PASS and FAIL, and Vitest's ✓, × and ❯, each before a test file's path.
    const marked = /^(PASS|FAIL|✓|×|❯)\s+(\S+)/.exec(text)
    if (marked && SCRIPT_TEST.test(marked[2]!.replace(/[:,]$/, ''))) {
      say(fileNamed(marked[2]!, files), marked[1] === 'PASS' || marked[1] === '✓' ? 'passed' : 'failed')
      continue
    }
    // Bun's cases under their file's heading: (pass) and (fail), or ✓ and ✗ in its older output.
    if (heading) {
      if (/^(?:\(pass\)|✓ )/.test(text)) say(heading, 'passed')
      else if (/^(?:\(fail\)|✗ )/.test(text)) say(heading, 'failed')
    }
    // Node's TAP, with each file a test of its own.
    const tap = /^(not ok|ok)\s+\d+\s+-\s+(\S+)/.exec(text)
    if (tap) say(fileNamed(tap[2]!, files), tap[1] === 'ok' ? 'passed' : 'failed')
    // The files Minitest's and RSpec's failures name.
    const failure = /^(?:rails test|bin\/rails test|rspec)\s+(\S+?):\d+/.exec(text) ?? /\[(\S+?_test\.rb):\d+\]:?$/.exec(text)
    if (failure) say(fileNamed(failure[1]!, files), 'failed')
  }
  return outcomes
}

/** The ref GitHub's checkout fetches for a pull request's merge with its base, and the merge commit's subject it prints. */
const MERGE_REF = /\brefs\/remotes\/pull\/\d+\/merge\b/
const MERGE_SUBJECT = /\bHEAD is now at [0-9a-f]+ Merge ([0-9a-f]{40}) into ([0-9a-f]{40})\b/
/** The command GitHub's checkout runs last, whose output is the commit it checked out. */
const CHECKED_OUT = /^\[command\]\S*git(?:\.exe)?"? log -1 --format=%H$/

/** The commit the job's first checkout ended on, as the line after its `git log -1 --format=%H` says, or undefined. */
function checkedOutIn(lines: readonly string[]): string | undefined {
  let at = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (CHECKED_OUT.test(lines[i]!.trim())) {
      at = i
      break
    }
  }
  if (at < 0) return undefined
  for (let i = at + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (trimmed !== '') return /^[0-9a-f]{40}$/.test(trimmed) ? trimmed : undefined
  }
  return undefined
}

/** A job's log read once: the test files it names with how each went, the runners it ran whole, and what it checked out. */
export function readCiJob(job: CiJobLog): CiJob {
  const lines = linesOf(job.log)
  const files = [...namedOutcomes(lines, null)].slice(0, MOST_FILES).map(([path, outcome]) => ({ path, outcome }))
  let subject: RegExpExecArray | null = null
  let hasMergeRef = false
  for (const line of lines) {
    if (subject === null) {
      const found = MERGE_SUBJECT.exec(line)
      if (found !== null) {
        subject = found
        break
      }
    }
    if (!hasMergeRef && MERGE_REF.test(line)) hasMergeRef = true
  }
  const merge = subject !== null || hasMergeRef
  const checkedOut = checkedOutIn(lines)
  return {
    name: job.name,
    url: job.url,
    conclusion: job.conclusion,
    files,
    wholeSuites: [...wholeSuites(commandsOf(lines))],
    ...(checkedOut ? { checkedOut } : {}),
    merge,
    ...(subject ? { mergeHead: subject[1]!, mergeBase: subject[2]! } : {}),
  }
}

/**
 * Each test file of the review the read jobs ran, in the order the review lists them, with the job that ran it. With
 * `wholeSuites` off, only the files a log names: a whole suite's pass names none.
 */
export function receiptsOf(jobs: readonly CiJob[], files: readonly string[], { wholeSuites = true }: { wholeSuites?: boolean } = {}): CiReceipt[] {
  const fileSet = new Set(files)
  const receipts = new Map<string, CiReceipt>()
  for (const job of jobs) {
    if (job.conclusion == null) continue
    const outcomes = new Map<string, 'passed' | 'failed'>()
    for (const named of job.files) {
      const file = fileNamed(named.path, fileSet)
      if (file && outcomes.get(file) !== 'failed') outcomes.set(file, named.outcome)
    }
    if (wholeSuites && job.conclusion === 'success') {
      for (const runner of job.wholeSuites) {
        for (const file of files) if (RUNS[runner](file) && !outcomes.has(file)) outcomes.set(file, 'passed')
      }
    }
    for (const [path, outcome] of outcomes) {
      const before = receipts.get(path)
      if (before?.outcome === 'failed') continue
      if (!before || outcome === 'failed') receipts.set(path, { path, outcome, job: job.name, url: job.url })
    }
  }
  return files.flatMap((file) => receipts.get(file) ?? [])
}

/** Each test file of the review CI ran at the commit, read from the jobs' logs. */
export const ciReceipts = (jobs: readonly CiJobLog[], files: readonly string[]): CiReceipt[] => receiptsOf(jobs.map(readCiJob), files)
