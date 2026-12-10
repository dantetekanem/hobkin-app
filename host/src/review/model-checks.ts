/**
 * The TLC checks a change review is given (050-tla-proofs in Change Review): hobkin's own runs, at the reviewed head, of
 * each TLA+ model the change adds, edits or touches a file of. They are matched as work mode matches them (hobkin's
 * `modelFacts`): that commit, the spec as committed there, and a run that broke before one that held. A run belongs to
 * a project for work evidence. Changed models can also be checked directly for a change or pull request.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { loadProofRuntime, readRun } from '../proofs.ts'
import { modeledFiles, modelFacts, modelsAt, readRuns, type StoredProofRun } from 'hobkin/src/cli/work/proofs.mjs'
import type { ModelCheck, ModelChecker } from '../../../packages/change-review/src/types.ts'
import { gitIn, type AssessRequest, type GitRun } from './assessment.ts'

const runGit = promisify(execFile)
const priority = (run: StoredProofRun, head: string) => Number(run.outcome === 'broken') * 2 + Number(run.checkedHead === head)

const RESULTS: Partial<Record<StoredProofRun['outcome'], ModelCheck['result']>> = { holds: 'holds', broken: 'violated', error: 'error' }

/** A run as the review reads it. Null for one that says nothing, such as a check that was stopped. */
function checkOf(run: StoredProofRun, models: string[]): ModelCheck | null {
  const result = RESULTS[run.outcome]
  if (!result) return null
  const steps = run.traceLength ? run.traceLength - 1 : undefined
  return {
    spec: run.spec,
    run: run.id,
    result,
    states: run.stats?.distinct ?? 0,
    rules: (run.rules ?? []).map(({ name, kind, status, words }) => ({ name, kind, held: status === 'holds', ...(words ? { words } : {}) })),
    unfired: (run.actions ?? []).filter((action) => !((action.count ?? 0) > 0)).map((action) => action.name),
    models,
    ...(result === 'violated' ? { broken: run.broken ?? 'a rule', ...(steps ? { steps } : {}) } : {}),
    ...(result === 'error' && run.message ? { message: run.message } : {}),
  }
}

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** Only matching committed inputs can speak for the review. Never follow a checkout link to run a check. */
export function checkerForReview(target: AssessRequest['target'], data: () => string, runtime = loadProofRuntime): ModelChecker {
  return async ({ spec, cfg, cwd, head, changed, signal }) => {
    signal?.throwIfAborted()
    const home = data()
    const root = await realpath(cwd)
    const committed = async (path: string) => {
      if (path.split('/').some((part) => !part || part === '..' || part === '.')) throw Error('Model path is outside the checkout')
      const git = async (...args: string[]) => (await runGit('git', args, { cwd: root, timeout: 5000, encoding: 'buffer', signal, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } })).stdout
      if (!/^100(?:644|755) blob /.test((await git('--literal-pathspecs', 'ls-tree', head, '--', path)).toString())) throw Error(`${path} is not a committed plain file`)
      return git('show', `${head}:${path}`)
    }
    const bytes = await committed(spec)
    const specHash = digest(bytes)
    const cfgHash = digest(await committed(cfg))
    const models = modeledFiles(bytes.toString()).filter((path) => changed.includes(path))
    const matches = (run: StoredProofRun) => run.head === head && run.spec === spec && run.cfg === cfg && run.specHash === specHash && run.cfgHash === cfgHash
    const cached = readRuns(home).filter((run) => matches(run) && ['broken', 'holds'].includes(run.outcome)).sort((a, b) => priority(b, head) - priority(a, head))[0]
    if (cached) return checkOf(cached, models) ?? undefined

    for (const [path, hash] of [[spec, specHash], [cfg, cfgHash]] as const) {
      const file = resolve(root, path)
      const refused = () => Error(`${path} is not a matching plain file inside the checkout`)
      if (await realpath(file) !== file) throw refused()
      const input = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        if (!(await input.stat()).isFile() || digest(await input.readFile({ signal })) !== hash) throw refused()
      } finally { await input.close() }
    }
    const { check, stop } = await runtime()
    if (!check || !stop) throw Error('The proof runtime cannot start and stop TLC')
    signal?.throwIfAborted()
    const started = await check({ home, spec, cfg, head, root, minutes: 10, ...(target.kind === 'change' ? { project: target.slug, item: target.item } : {}) }) as { id?: string } | null
    const id = started?.id
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('The proof runtime did not return a run id')
    const folder = join(home, 'proofs', id)
    const since = Date.now()
    let ended: number | undefined
    try {
      for (;;) {
        signal?.throwIfAborted()
        const text = await readFile(join(folder, 'result.json'), { encoding: 'utf8', signal }).catch(error => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (text != null) {
          const result = JSON.parse(text) as StoredProofRun
          if (!['holds', 'broken'].includes(result.outcome)) throw Error(result.message ?? `TLC ${result.outcome}`)
          if (!matches(result)) throw Error('TLC did not check the committed model and configuration')
          return checkOf(result, models) ?? undefined
        }
        const run = readRun(folder, id)
        if (!run && Date.now() - since >= 30000) throw Error('TLC wrote no start record in 30 seconds')
        if (run && run.outcome !== 'checking') {
          ended ??= Date.now()
          if (Date.now() - ended >= 1000) throw Error(run.message ?? 'TLC ended without a result record')
        }
        await delay(200, undefined, { signal })
      }
    } finally {
      if (signal?.aborted) await stop({ home, id })
    }
  }
}

/** What hobkin's runs say at `head` of the models the change from `base` adds, edits or touches a file of. */
export async function modelChecksAt({ data, slug, repo, base, head, git = gitIn }: { data: string; slug: string; repo: string; base: string; head: string; git?: GitRun }): Promise<ModelCheck[]> {
  // A run records the whole commit it checked.
  const at = await git(repo, 'rev-parse', '--verify', `${head}^{commit}`)
  const changed = (await git(repo, 'diff', '--name-only', base, at)).split('\n').filter(Boolean)
  const specs = await modelsAt(repo, at, changed)
  if (!specs.length) return []
  const runs = readRuns(data).filter((run) => {
    const spec = specs.find((entry) => entry.spec === run.spec)
    return !spec?.cfgHash || (run.cfg === run.spec.replace(/\.tla$/, '.cfg') && run.cfgHash === spec.cfgHash)
  })
  return modelFacts(runs, { slug, head: at, specs }).flatMap((fact) => {
    const spec = specs.find((entry) => entry.spec === fact.spec)!
    const run = spec.cfgHash
      ? runs.filter((entry) => entry.project === slug && entry.spec === spec.spec && entry.head === at && entry.specHash === spec.sha256 && ['holds', 'broken'].includes(entry.outcome)).sort((a, b) => priority(b, at) - priority(a, at))[0]
      : runs.find((entry) => entry.id === fact.run)
    const check = run ? checkOf(run, spec.covers) : null
    return check ? [check] : []
  })
}

/**
 * The checks one review is given: a hobkin change's, read from hobkin's home. None for a pull request, and none when
 * they cannot be read, which is logged: the review then goes on as a review of a change with no TLA+ model does.
 */
export async function reviewModelChecks(
  { target, cwd, base, head }: Pick<AssessRequest, 'target' | 'cwd' | 'base' | 'head'>,
  { data, log }: { data: () => string; log?: (line: string) => void },
): Promise<ModelCheck[]> {
  if (target.kind !== 'change') return []
  try {
    return await modelChecksAt({ data: data(), slug: target.slug, repo: cwd, base, head })
  } catch (error) {
    log?.(`Change review at ${head.slice(0, 7)}: its model checks could not be read, so the Reviewer goes without them: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
}
