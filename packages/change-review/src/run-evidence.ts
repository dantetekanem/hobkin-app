import type { TestRun, TestRunOutcome } from './types.ts'

const MINITEST_TOTALS = /^\s*(\d+) (?:runs|tests), \d+ assertions?, (\d+) failures?, (\d+) errors?, (\d+) skips?\s*$/m

/** Older Minitest receipts combined E and F. Only an unambiguous error-only report distinguishes them after the fact. */
export function errorOnlyCount(tail: string): number | undefined {
  const reports = [...tail.replace(/\x1b\[[\d;]*m/g, '').matchAll(new RegExp(MINITEST_TOTALS, 'gm'))]
  if (reports.length !== 1) return undefined
  const [, total, failures, errors, skipped] = reports[0]!.map(Number)
  return failures === 0 && errors > 0 && Number.isSafeInteger(total) && errors + skipped <= total ? errors : undefined
}

/** Read the runner's counts, never the number of paths on the command line. */
function counts(output: string): { passed: number; failed: number; skipped: number } | null {
  const rails = MINITEST_TOTALS.exec(output)
  const rspec = /^\s*(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?\s*$/m.exec(output)
  if (rails || rspec) {
    const m = (rails ?? rspec)!
    const failed = Number(m[2]) + (rails ? Number(m[3]) : 0)
    const skipped = Number(m[rails ? 4 : 3] ?? 0)
    return { passed: Number(m[1]) - failed - skipped, failed, skipped }
  }
  const pass = /^(?:# |ℹ )pass (\d+)\s*$/m.exec(output) ?? /^\s*(\d+) pass\s*$/m.exec(output)
  const fail = /^(?:# |ℹ )fail (\d+)\s*$/m.exec(output) ?? /^\s*(\d+) fail\s*$/m.exec(output)
  if (pass && fail) {
    const skipped = [...output.matchAll(/^(?:(?:# |ℹ )(?:skipped|todo) (\d+)|\s*(\d+) (?:skip|todo))\s*$/gm)].reduce((n, m) => n + Number(m[1] ?? m[2]), 0)
    return { passed: Number(pass[1]), failed: Number(fail[1]), skipped }
  }
  const cargo = /^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;/m.exec(output)
  if (cargo) {
    return { passed: Number(cargo[1]), failed: Number(cargo[2]), skipped: Number(cargo[3]) }
  }
  const tests = /^\s*Tests:?\s+((?:\d+ (?:passed|failed|skipped|pending|todo|total)\b)[^\n]*)/m.exec(output)?.[1]
  if (!tests) return null
  const count = (label: string) => Number(tests.match(new RegExp(`(\\d+) ${label}\\b`))?.[1] ?? 0)
  return { passed: count('passed'), failed: count('failed'), skipped: count('skipped') + count('pending') + count('todo') }
}

export function runOutcome(run: { code: number; aborted: boolean; timedOut: boolean; cases: NonNullable<TestRun['cases']>; tail: string }, setup: string | null): TestRunOutcome {
  if (run.aborted || run.timedOut) return 'inconclusive'
  if (setup) return 'setup-failed'
  if (/^\s*No test(?: files|s) found\b/m.test(run.tail)) return 'not-run'
  const totals = counts(run.tail.replace(/\x1b\[[\d;]*m/g, ''))
  const saw = (status: 'passed' | 'failed' | 'skipped') => (totals?.[status] ?? 0) > 0 || run.cases.some(c => c.status === status)
  if (saw('failed')) return 'failed'
  if (run.code !== 0) return 'inconclusive'
  if (saw('passed')) return saw('skipped') ? 'passed-with-skips' : 'passed'
  if (saw('skipped')) return 'skipped'
  return totals ? 'not-run' : 'inconclusive'
}
