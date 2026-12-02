import type { TestRunOutcome } from './types.ts'

const outcomeWords: Record<TestRunOutcome, string> = {
  passed: 'the requested tests passed',
  'passed-with-skips': 'some tests passed and others were skipped',
  failed: 'the runner reported test failures',
  skipped: 'the runner skipped the tests',
  'setup-failed': 'setup failed; tests did not run',
  'not-run': 'tests did not run',
  inconclusive: 'the command did not establish a test result',
}

export function runWords(outcome: string): string {
  return Object.hasOwn(outcomeWords, outcome) ? outcomeWords[outcome as TestRunOutcome] : 'test outcome unknown'
}

interface RunEvidence {
  kind?: string
  node?: string
  outcome?: string
  exit_code?: number
  not_run?: unknown
  failed?: string[]
}

export interface TestGraph {
  runs?: RunEvidence[]
  nodes?: { runs?: RunEvidence[]; facts?: { proof?: { evidence?: string } } }[]
  not_run?: { why?: unknown }[]
}

/** Old graphs kept runs on nodes, then also at the root. A process exit alone was sometimes turned into a test verdict. */
export function assessTestEvidence(graph: TestGraph | null): { obsolete: true; why: string } | { obsolete: false; why: string | null } {
  const runs = graph?.runs ?? graph?.nodes?.flatMap(node => node.runs ?? []) ?? []
  const ambiguous = runs.some(run => !run.outcome && (run.not_run || run.exit_code != null))
  if (ambiguous) return { obsolete: true, why: 'The old review used a test command without a verified outcome. Review this range again.' }
  for (const run of runs) {
    if (run.kind !== 'baseline' || run.node) continue
    if (run.outcome === 'passed' && run.exit_code === 0 && !run.not_run && !run.failed?.length) continue
    const why = run.outcome === 'passed' ? 'the pass conflicts with its command result' : runWords(run.outcome ?? '')
    return { obsolete: false, why: `Baseline: ${why}.${typeof run.not_run === 'string' ? ` ${run.not_run}` : ''}` }
  }
  if (!runs.length) {
    const proof = graph?.nodes?.find(node => node.facts?.proof?.evidence?.startsWith('tests were not run: '))?.facts?.proof?.evidence
    if (proof) return { obsolete: false, why: proof }
  }
  const missing = graph?.not_run?.[0]
  if (missing) return { obsolete: false, why: `A test file was not run.${typeof missing.why === 'string' ? ` ${missing.why}` : ''}` }
  return { obsolete: false, why: null }
}
