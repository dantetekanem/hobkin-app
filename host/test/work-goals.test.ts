import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { readGoals } from 'hobkin/src/cli/work/goals.mjs'
import { chooseProject, fileItem, readItems } from 'hobkin/src/cli/work/store.mjs'
import { runCommand } from '../src/commands.ts'
import { goalHandlers } from '../src/work-goals.ts'
import { temporaryDirectory } from './support.ts'

// 080-project-goals: Plan it starts the hobkin that plans a goal with the user, and the goal's buttons change it.
const WORDS = "Let's plan a paid option to monetize the application."
const HOBKIN = 'a1b2c3d4'

/** A home with one project taken at a folder on this Mac, and the hobkins Plan it starts, recorded. */
function fixture(t: TestContext, { starts = true } = {}) {
  const root = temporaryDirectory(t)
  const folder = join(root, 'hobkin-api')
  mkdirSync(folder)
  chooseProject(root, folder, 'important')
  const started: { cwd: string; title: string; text: string }[] = []
  let refreshed = 0
  const handlers = goalHandlers({
    root: () => root,
    start: async (hobkin) => {
      started.push(hobkin)
      if (!starts) throw Error('That model cannot run.')
      return { id: HOBKIN, run: null }
    },
    refresh: async () => {
      refreshed += 1
    },
  })
  return { root, folder, handlers, started, refreshed: () => refreshed }
}

const valueOf = (outcome: Awaited<ReturnType<typeof runCommand>>) => {
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.error.message)
  return outcome.value as Record<string, string>
}

test("a goal starts its planning hobkin in the project's folder, told its words and id, and is linked to it", async (t) => {
  const { root, folder, handlers, started, refreshed } = fixture(t)

  const added = valueOf(await runCommand(handlers, 'work.goal.add', { slug: 'hobkin-api', words: `  ${WORDS}  ` }))

  const [goal] = readGoals(root, 'hobkin-api')
  assert.deepEqual(added, { goal: goal!.id, hobkin: HOBKIN })
  assert.equal(goal!.words, WORDS)
  assert.equal(goal!.hobkin, HOBKIN)
  assert.equal(started.length, 1)
  const [brief] = started
  assert.equal(brief!.cwd, folder)
  assert.equal(brief!.title, `Goal: ${WORDS}`)
  for (const told of [WORDS, goal!.id, 'hobkin-api', 'hobkin work item hobkin-api', `"goal":"${goal!.id}"`]) assert.ok(brief!.text.includes(told), told)
  assert.equal(refreshed(), 1, 'the window hears of it at once')
})

test('a project work mode has not taken takes no goal, and a goal whose hobkin could not start is not kept', async (t) => {
  const { root, handlers, started } = fixture(t)
  const unknown = await runCommand(handlers, 'work.goal.add', { slug: 'nowhere', words: WORDS })
  assert.deepEqual(unknown, { ok: false, error: { code: 'unavailable', message: 'Work mode has not taken nowhere, so it takes no goal.' } })
  assert.deepEqual(started, [])

  const failing = fixture(t, { starts: false })
  const refused = await runCommand(failing.handlers, 'work.goal.add', { slug: 'hobkin-api', words: WORDS })
  assert.deepEqual(refused, { ok: false, error: { code: 'failed', message: 'That model cannot run.' } })
  assert.deepEqual(readGoals(failing.root, 'hobkin-api').map(({ state }) => state), ['removed'])
  assert.deepEqual(readGoals(root, 'hobkin-api'), [])
})

test("a goal's buttons pause, resume and remove it, and say what came of it", async (t) => {
  const { root, handlers } = fixture(t)
  const { goal } = valueOf(await runCommand(handlers, 'work.goal.add', { slug: 'hobkin-api', words: WORDS }))
  fileItem(root, 'hobkin-api', { key: 'pricing', kind: 'feature', title: 'Pricing page', brief: 'The page and its proof.', goal } as never)
  const change = (state: string) => runCommand(handlers, 'work.goal.change', { slug: 'hobkin-api', goal, state })

  assert.deepEqual(valueOf(await change('paused')), { message: 'Paused. Its tasks wait in the queue, and one already running finishes.' })
  assert.deepEqual(valueOf(await change('active')), { message: 'Resumed. Its tasks can start again.' })
  assert.deepEqual(valueOf(await change('removed')), { message: 'Removed. It dropped 1 task that waited; finished work, branches and PRs stay.' })
  assert.deepEqual(readItems(root, 'hobkin-api').map(({ state }) => state), ['dropped'])
  assert.deepEqual(await change('active'), { ok: false, error: { code: 'unavailable', message: 'The goal ' + goal + ' of hobkin-api was removed, so it takes nothing more.' } })
})

test("the window's Work state carries each project's goals as hobkin's status lists them, and leaves out what is not one", async () => {
  const { workFrom } = await import('../src/work.ts')
  const goal = { id: 'a1b2c3', words: WORDS, state: 'active', phase: 'building', hobkin: HOBKIN, tasks: { total: 3, finished: 1, working: 1 }, at: '2026-11-28T12:00:00.000Z' }
  const broken = [{ id: 'nope' }, { ...goal, id: 'b2c3d4', phase: 'exploding' }, 'not even a goal']
  const project = { slug: 'hobkin-api', name: 'hobkin-api', state: 'chosen', goals: [goal, ...broken] }
  const work = workFrom({ work: { projects: [project, { slug: 'other', state: 'chosen' }] } } as never)!

  const [withGoals, without] = work.projects
  assert.deepEqual(withGoals!.goals, [goal])
  assert.equal(without!.goals, undefined, 'a project with none, or a hobkin from before goals, sends none')
})
