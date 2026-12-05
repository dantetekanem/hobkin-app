import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as hegel from '@hegeldev/hegel'
import * as gs from '@hegeldev/hegel/generators'
import { deployCandidate } from 'hobkin/src/cli/work/deploy-candidate.mjs'
import { branched, git, repository } from '../../packages/hobkin/test/helpers/work-fixture.mjs'

function history(t) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-history-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = repository(root, 'app')
  const main = [git(repo, 'rev-parse', 'HEAD')]
  branched(repo, 'feature')
  branched(repo, 'diverged')
  for (let step = 1; step <= 3; step++) {
    git(repo, 'commit', '--allow-empty', '-qm', `landing ${step}`)
    main.push(git(repo, 'rev-parse', 'HEAD'))
  }
  git(repo, 'merge', '-q', '--no-ff', '-m', 'land feature', 'feature')
  main.push(git(repo, 'rev-parse', 'HEAD'))
  return { repo, main }
}

const landing = sha => ({ landed: { sha } })

test('only an uninterrupted set of landings since live yields its exact tip', async t => {
  const { repo, main } = history(t)
  await hegel.testAsync(async tc => {
    const recorded = tc.draw(gs.integers({ minValue: 0, maxValue: 15 }), 'landingMask')
    const selected = main.slice(1).filter((_, i) => (recorded & (1 << i)) !== 0)
    // The eligible sets are precisely the nonempty prefixes of our known four landings.
    const prefix = main.slice(1, 1 + selected.length)
    const eligible = selected.length > 0 && prefix.every((sha, i) => sha === selected[i])
    const candidate = await deployCandidate(repo, selected.toReversed().map(landing), main[0])
    assert.equal(candidate, eligible ? selected.at(-1) : null)
  }, { testCases: 16, reportMultipleFailures: false, printBlob: true, database: hegel.Database.disabled })
})

test('unreadable commits, side parents and diverged default refs cannot authorize a revision', async t => {
  const { repo, main } = history(t)
  assert.equal(await deployCandidate(repo, [landing('f'.repeat(40))], main[0]), null)
  const feature = git(repo, 'rev-parse', 'feature')
  assert.equal(await deployCandidate(repo, [landing(feature)], main[0]), null)
  git(repo, 'update-ref', 'refs/remotes/origin/main', git(repo, 'rev-parse', 'diverged'))
  assert.equal(await deployCandidate(repo, [landing(main[1])], main[0]), null)
})
