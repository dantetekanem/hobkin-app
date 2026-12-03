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

type Runner = 'script' | 'minitest' | 'rspec'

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
    const words = command.split(/\s+/)
    const named = (from: number) => words.slice(from).some((word) => !word.startsWith('-') && !/^\d+$/.test(word))
    if (/^bun\s+test\b/.test(command) && !named(2)) whole.add('script')
    else if (/^(?:bundle\s+exec\s+)?(?:bin\/)?rails\s+test$/.test(command)) whole.add('minitest')
    else if (/^(?:bundle\s+exec\s+)?(?:bin\/)?rspec$/.test(command)) whole.add('rspec')
  }
  return whole
}

/** The review's test file a path in a log names: the same path, or one that ends with it, as a runner's own folder makes it. */
function fileNamed(written: string, files: readonly string[]): string | undefined {
  const path = written.replace(/^\.\//, '')
  return files.find((file) => path === file || path.endsWith(`/${file}`))
}

/** What a log says of each file it names: failed wins over passed. */
function namedOutcomes(lines: readonly string[], files: readonly string[]): Map<string, 'passed' | 'failed'> {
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
    if (heading && /^(?:\(pass\)|✓ )/.test(text)) say(heading, 'passed')
    if (heading && /^(?:\(fail\)|✗ )/.test(text)) say(heading, 'failed')
    // Node's TAP, with each file a test of its own.
    const tap = /^(not ok|ok)\s+\d+\s+-\s+(\S+)/.exec(text)
    if (tap) say(fileNamed(tap[2]!, files), tap[1] === 'ok' ? 'passed' : 'failed')
    // The files Minitest's and RSpec's failures name.
    const failure = /^(?:rails test|bin\/rails test|rspec)\s+(\S+?):\d+/.exec(text) ?? /\[(\S+?_test\.rb):\d+\]:?$/.exec(text)
    if (failure) say(fileNamed(failure[1]!, files), 'failed')
  }
  return outcomes
}

/** Each test file of the review CI ran at the commit, in the order the review lists them, with the job that ran it. */
export function ciReceipts(jobs: readonly CiJobLog[], files: readonly string[]): CiReceipt[] {
  const receipts = new Map<string, CiReceipt>()
  for (const job of jobs) {
    if (job.conclusion == null) continue
    const lines = linesOf(job.log)
    const outcomes = namedOutcomes(lines, files)
    if (job.conclusion === 'success') {
      for (const runner of wholeSuites(commandsOf(lines))) {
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
