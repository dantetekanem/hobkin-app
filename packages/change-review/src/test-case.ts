type Receipt = { path: string; name: string; status: 'passed' | 'failed' | 'skipped'; line?: number }

/** A suite the scan names around a case: `describe "cart" ` or `describe "cart".`, each suite of a nest in turn. */
const SUITE = /^(?:describe|context|suite) "([^"\n]+)"([ .])/
/** A Rails test as the scan names it: its class, then `test "words"`. */
const RAILS_TEST = /^([A-Z]\w*(?:::[A-Z]\w*)*) test "(.*)"$/

/** The name a script runner prints for a case the scan names in suites: `cart > empty > case`. Undefined for a suite with no case. */
function suitedName(symbol: string): string | undefined {
  let name = symbol
  let nested = false
  const suites: string[] = []
  for (let suite; (suite = SUITE.exec(name)); ) {
    suites.push(suite[1]!)
    name = name.slice(suite[0].length)
    nested = suite[2] === ' '
  }
  return nested ? undefined : [...suites, name].join(' > ')
}

/** The name Minitest prints for a Rails test: Rails defines `test "has no total"` as `test_has_no_total`, each run of spaces one `_`. */
function minitestName(symbol: string): string | undefined {
  const test = RAILS_TEST.exec(symbol)
  return test ? `${test[1]}#test_${test[2]!.replace(/[ \t\r\n\f\v]+/g, '_')}` : undefined
}

/** The normalized runner case name for a scan symbol, or undefined when the symbol is a suite without a case. */
export function caseNameOf(symbol: string): string | undefined {
  return minitestName(symbol) ?? suitedName(symbol)
}

/** Pre-indexes a run's case receipts by `path\0name` for O(1) lookups across definitions. */
export function indexRunCases(cases: readonly Receipt[]): Map<string, Receipt[]> {
  const index = new Map<string, Receipt[]>()
  for (const receipt of cases) {
    const key = `${receipt.path}\0${receipt.name}`
    const list = index.get(key)
    if (list) list.push(receipt)
    else index.set(key, [receipt])
  }
  return index
}

/** Indexed equivalent of `caseOutcome` using a pre-computed `caseNameOf` and `indexRunCases` map. */
export function caseOutcomeIndexed(
  run: { cases?: readonly Receipt[]; not_run?: string; outcome?: string },
  path: string,
  name: string | undefined,
  lines: readonly [number, number] | undefined,
  index: ReadonlyMap<string, readonly Receipt[]>,
): Receipt['status'] | undefined {
  if (name === undefined || (run.not_run && run.outcome !== 'skipped') || !run.cases?.length) return undefined
  const candidates = index.get(`${path}\0${name}`)
  if (!candidates?.length) return undefined
  let match: Receipt | undefined
  for (const receipt of candidates) {
    if (receipt.line === undefined || !lines || (lines[0] <= receipt.line && receipt.line <= lines[1])) {
      if (match !== undefined) return undefined
      match = receipt
    }
  }
  const status = match?.status
  return run.not_run && status !== 'skipped' ? undefined : status
}

/**
 * The case's result in a run, when the runner gave it its own: by its file and its name, and inside the test's lines
 * when the runner says where the case is. Scan symbols use `describe "cart" describe "empty".case` and
 * `CartTest test "words"`; runners print `cart > empty > case` and `CartTest#test_words`, and a `def test_words` is
 * named as Minitest names it. Never match just the leaf of a suite or expand a parameterized template.
 */
export function caseOutcome(run: { cases?: readonly Receipt[]; not_run?: string; outcome?: string }, path: string, symbol?: string, lines?: readonly [number, number]): Receipt['status'] | undefined {
  if (!symbol || (run.not_run && run.outcome !== 'skipped') || !run.cases?.length) return undefined
  const name = caseNameOf(symbol)
  if (name === undefined) return undefined
  const placed = (receipt: Receipt) => receipt.line === undefined || !lines || (lines[0] <= receipt.line && receipt.line <= lines[1])
  const matches = run.cases.filter((receipt) => receipt.path === path && receipt.name === name && placed(receipt))
  const status = matches.length === 1 ? matches[0]!.status : undefined
  return run.not_run && status !== 'skipped' ? undefined : status
}
