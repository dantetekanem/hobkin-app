import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exactProjectPicks, retainedProjectNames } from '../src/features/onboarding/project-pick-offer.ts'

const old = { folder: '/old', projects: [{ name: 'same', path: '/old/same', git: true }, { name: 'other', path: '/old/other', git: true }] }
const replacement = { folder: '/replacement', projects: [{ name: 'same', path: '/replacement/same', git: true }] }

test('initial setup resolves exact offered children only, preserving pick order', () => {
  assert.deepEqual(exactProjectPicks(old, old, '/old', ['other','same']), [old.projects[1],old.projects[0]])
  assert.deepEqual(exactProjectPicks(old, old, '/old', []), [])
  assert.equal(exactProjectPicks(old, old, '/old', ['Same']), null)
  assert.equal(exactProjectPicks(old, old, '/old', ['missing']), null)
  assert.equal(exactProjectPicks(old, old, '/old', ['same','same']), null)
})

test('back/cancel, replacement parent and re-rendered same-title offer cannot save an obsolete pick', () => {
  assert.equal(exactProjectPicks(old, null, '/old', ['same']), null)
  assert.equal(exactProjectPicks(old, replacement, '/replacement', ['same']), null)
  assert.equal(exactProjectPicks(old, {...old}, '/old', ['same']), null)
  assert.equal(exactProjectPicks(old, old, '/replacement', ['same']), null)
  const ambiguous = { ...old, projects: [...old.projects, replacement.projects[0]!] }
  assert.equal(exactProjectPicks(ambiguous, ambiguous, '/old', ['same']), null)
  assert.deepEqual(exactProjectPicks(replacement, replacement, '/replacement', ['same']), replacement.projects)
  assert.deepEqual(retainedProjectNames(old.projects, replacement.projects),[])
  assert.deepEqual(retainedProjectNames([...old.projects].reverse(),old.projects),['other','same'])
})
