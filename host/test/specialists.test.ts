import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { applyHostTiers, readHostTiers } from '../src/tiers.ts'
import { temporaryDirectory } from './support.ts'
import type { SpecialistSettings } from '#shared/tiers/specialists.ts'

const specialists: SpecialistSettings = {
  mode: 'specialists', balance: false,
  roles: [{ id: 'lead', label: 'Team lead', models: [{ engine: 'pi', model: 'fake/one', effort: 'high' }] }],
}
const catalog = { getModel: (provider: string, id: string) => ({ provider, id, reasoning: true }) }

test('only the extension actually selected by the owner can enable specialist delegation, without updating a version pin', async t => {
  const root = temporaryDirectory(t)
  const home = temporaryDirectory(t)
  const selectedTeamsPackage = temporaryDirectory(t)
  const options = { selectedTeamsPackage }
  initialize(root, { cwd: root })
  const write = (name: string, marker?: number) => writeFileSync(join(selectedTeamsPackage, 'package.json'), JSON.stringify({ name, hobkinSpecialists: marker, pi: { externalHarnesses: ['agy-acp-v1'] } }))
  write('pi-extended-teams')
  assert.equal((await readHostTiers(root, home, options)).specialistsSupported, false)
  await assert.rejects(applyHostTiers(root, { specialists }, catalog, home, undefined, options), /pi-extended-teams/)
  write('different-package', 1)
  assert.equal((await readHostTiers(root, home, options)).specialistsSupported, false)
  write('pi-extended-teams', 1)
  const result = await applyHostTiers(root, { specialists }, catalog, home, undefined, options)
  assert.equal(result.specialistsSupported, true)
  assert.deepEqual(result.specialists, specialists)
  assert.deepEqual((await readHostTiers(root, home, options)).specialists, specialists)
  write('pi-extended-teams')
  const older = await readHostTiers(root, home, options)
  assert.equal(older.specialistsSupported, false)
  assert.deepEqual(older.specialists?.roles, specialists.roles)
  assert.equal((await applyHostTiers(root, { specialists: { ...specialists, mode: 'tiers' } }, undefined, home, undefined, options)).specialists?.mode, 'tiers')
})
