import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AUTORESEARCH_MISSING, autoresearchMissing } from '../src/autoresearch.ts'

test('Autoresearch can run where Pi loads pi-autoresearch, from npm or from git, and nowhere else', async () => {
  const fromNpm = '/agent/npm/node_modules/pi-autoresearch/extensions/pi-autoresearch/index.ts'
  const fromGit = '/agent/git/github.com/davebcn87/pi-autoresearch/extensions/pi-autoresearch/index.ts'
  for (const path of [fromNpm, fromGit]) {
    assert.equal(await autoresearchMissing('/project', async () => ['/agent/npm/node_modules/pi-extended-teams/index.ts', path]), null, path)
  }
  // A name that only begins the same is another package.
  assert.equal(await autoresearchMissing('/project', async () => ['/agent/npm/node_modules/pi-autoresearch-fork/index.ts']), AUTORESEARCH_MISSING)
  assert.equal(await autoresearchMissing('/project', async () => []), AUTORESEARCH_MISSING)

  const asked: string[] = []
  await autoresearchMissing('/project', async (cwd) => (asked.push(cwd), []))
  assert.deepEqual(asked, ['/project'], 'it asks about the folder the hobkin works in')

  const failed = await autoresearchMissing('/project', async () => { throw new Error('settings.json is not JSON') })
  assert.equal(failed, 'hobkin could not read which extensions Pi loads here: settings.json is not JSON')
})
