import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { requestFolder } from 'hobkin/src/cli/hobkin-tell.mjs'
import { REVIEW_REQUESTS } from 'hobkin/src/cli/review-command.mjs'
import { answerAgentRequest, takeAgentRequests, type AgentRequestsSeat } from '../src/review/agent-requests.ts'
import { temporaryDirectory } from './support.ts'

const REVIEW = 'change:hobkin:7d02c9'
const OTHER_REVIEW = 'pr:them/rpg/183'
const AGENT = '00000001'
const OTHER_AGENT = '00000002'
const TOKEN = 'a'.repeat(32)
const OTHER_TOKEN = 'b'.repeat(32)

/**
 * A host where two turns run: one of the review's own agent, and one of another review's agent. Its review commands
 * answer with the command they ran, so a test sees what went.
 */
function seated(home: string | null = null) {
  const ran: { command: string; args: unknown }[] = []
  const turns: Record<string, { id: string; title: string; run: string }> = {
    [TOKEN]: { id: AGENT, title: 'Review: Say what hobkin is doing', run: 'first' },
    [OTHER_TOKEN]: { id: OTHER_AGENT, title: 'Review: Fix the rpg', run: 'other' },
  }
  const agents: Record<string, string> = { [REVIEW]: AGENT, [OTHER_REVIEW]: OTHER_AGENT }
  const seat: AgentRequestsSeat = {
    home: () => home,
    turnOf: (token) => turns[token] ?? null,
    agentOf: (review) => agents[review] ?? null,
    currentHead: async () => null,
    confirm: async () => false,
    run: async (command, args) => {
      ran.push({ command, args })
      return { ok: true, value: { ran: command } }
    },
  }
  return { seat, ran }
}

test("the review's agent reads and acts on its own review: each allowed command runs as asked", async () => {
  const { seat, ran } = seated()
  const asks = [
    { command: 'review.map', args: { id: REVIEW } },
    { command: 'review.again', args: { id: REVIEW } },
    { command: 'review.open', args: { id: REVIEW } },
    { command: 'review.code', args: { id: REVIEW, node: 'n1' } },
    { command: 'review.show', args: { id: REVIEW, step: 2 } },
    { command: 'review.show-code', args: { id: REVIEW, node: 'n1', startLine: 2 } },
    { command: 'review.note', args: { id: REVIEW, intent: 'comment', node: 'n1', text: 'It retries forever.' } },
  ]

  const answers = []
  for (const ask of asks) answers.push(await answerAgentRequest(seat, { token: TOKEN, ...ask }))

  assert.deepEqual(answers, asks.map(({ command }) => ({ ok: true, value: { ran: command } })))
  assert.deepEqual(ran, asks)
})

test("a token that names no running turn, or the turn of another review's agent, is refused, and nothing runs", async () => {
  const { seat, ran } = seated()
  const ask = { command: 'review.again', args: { id: REVIEW } }

  const unknown = await answerAgentRequest(seat, { token: 'c'.repeat(32), ...ask })
  const tokenless = await answerAgentRequest(seat, ask)
  const unreadable = await answerAgentRequest(seat, null)
  const anotherAgent = await answerAgentRequest(seat, { token: OTHER_TOKEN, ...ask })

  for (const answer of [unknown, tokenless, unreadable]) assert.deepEqual(answer, { ok: false, error: "Nothing was done: that is not a turn hobkin is running now. hobkin review works only from a review agent's own turn, while it runs." })
  assert.deepEqual(anotherAgent, { ok: false, error: `Nothing was done: you are not the agent of ${REVIEW}. Name the review you were started for, by the id in your brief.` })
  assert.deepEqual(ran, [])
})

test('a command outside the allowed commands is refused, and nothing runs', async () => {
  const { seat, ran } = seated()

  for (const command of ['review.preview', 'review.verdict', 'review.remove', 'review.prepare', 'hobkin.start', 42, undefined]) {
    const answer = await answerAgentRequest(seat, { token: TOKEN, command, args: { id: REVIEW } })
    assert.deepEqual(answer, { ok: false, error: 'Nothing was done: hobkin review runs review.map, review.code, review.show, review.show-code, review.note, review.again, review.open and review.action, and nothing else.' }, String(command))
  }

  assert.deepEqual(ran, [])
})

test("another review's id is refused, even one with an agent of its own, and so is a request that names no review", async () => {
  const { seat, ran } = seated()

  const another = await answerAgentRequest(seat, { token: TOKEN, command: 'review.note', args: { id: OTHER_REVIEW, intent: 'comment', node: 'n1', text: 'x' } })
  const unknown = await answerAgentRequest(seat, { token: TOKEN, command: 'review.map', args: { id: 'change:hobkin:nothing' } })
  const nameless = [{}, { id: 7 }, 'map', null].map((args) => answerAgentRequest(seat, { token: TOKEN, command: 'review.map', args }))

  assert.deepEqual(another, { ok: false, error: `Nothing was done: you are not the agent of ${OTHER_REVIEW}. Name the review you were started for, by the id in your brief.` })
  assert.deepEqual(unknown, { ok: false, error: 'Nothing was done: you are not the agent of change:hobkin:nothing. Name the review you were started for, by the id in your brief.' })
  for (const answer of await Promise.all(nameless)) assert.deepEqual(answer, { ok: false, error: 'Nothing was done: name the review by its id, as in {"id": "<the review id in your brief>"}.' })
  assert.deepEqual(ran, [])
})

test("the command's own refusal comes back in its words", async () => {
  const { seat } = seated()
  seat.run = async () => ({ ok: false, error: { code: 'invalid-arguments', message: 'need "step" or "node", and only one' } })

  const answer = await answerAgentRequest(seat, { token: TOKEN, command: 'review.show', args: { id: REVIEW } })

  assert.deepEqual(answer, { ok: false, error: 'need "step" or "node", and only one' })
})

test('a home where no command asked is left as it is, and so is a host where hobkin is not open', async (t) => {
  const home = temporaryDirectory(t)

  await takeAgentRequests(seated(home).seat)
  await takeAgentRequests(seated(null).seat)

  assert.equal(existsSync(join(home, 'runtime', REVIEW_REQUESTS)), false)
})

test('only a human confirmation of the host’s checkout plan can authorize the agent’s merge', async () => {
  const { seat, ran } = seated()
  const head = 'a'.repeat(40)
  const keepEditsOn = 'local-edits/test'
  const request = { token: TOKEN, command: 'review.action', args: { id: REVIEW, head, verdict: 'approve-merge' } }
  seat.currentHead = async () => head
  seat.run = async (command, args) => {
    ran.push({ command, args })
    return { ok: true, value: command === 'review.preview'
      ? { verdict: 'approve-merge', confirm: 'b'.repeat(64), lines: [`Switch to ${keepEditsOn} and merge.`], keepEditsOn }
      : { message: 'Merged.' } }
  }
  assert.equal((await answerAgentRequest(seat, { ...request, args: { ...request.args, keepEditsOn } })).ok, false)
  assert.equal((await answerAgentRequest(seat, request)).ok, false)
  assert.deepEqual(ran.map(c => c.command), ['review.preview'])
  seat.confirm = async text => text.includes(keepEditsOn)
  assert.equal((await answerAgentRequest(seat, request)).ok, true)
  assert.deepEqual(ran.map(c => c.command), ['review.preview', 'review.preview', 'review.verdict'])
  assert.equal((ran.at(-1)!.args as { keepEditsOn: string }).keepEditsOn, keepEditsOn)
})

test('each request waiting in the home is answered once', async (t) => {
  const home = temporaryDirectory(t)
  const { seat, ran } = seated(home)
  const folder = requestFolder(home, REVIEW_REQUESTS)
  const id = '00000000-0000-4000-8000-000000000001'
  writeFileSync(join(folder, `${id}.json`), JSON.stringify({ token: TOKEN, command: 'review.map', args: { id: REVIEW } }))

  await takeAgentRequests(seat)
  await takeAgentRequests(seat)

  assert.deepEqual(JSON.parse(readFileSync(join(folder, `${id}.answer.json`), 'utf8')), { ok: true, value: { ran: 'review.map' } })
  assert.equal(existsSync(join(folder, `${id}.json`)), false)
  assert.equal(ran.length, 1)
})

const HEAD = 'a'.repeat(40)

test('an agent action uses the host preview and confirmation, and a full current head', async () => {
  const { seat, ran } = seated()
  seat.currentHead = async () => HEAD
  seat.confirm = async (text) => { assert.match(text, /Merge the branch/); return true }
  const landed: unknown[] = []
  seat.landed = (message) => landed.push(message)
  const run = seat.run
  seat.run = async (command, args) => {
    if (command === 'review.preview') {
      ran.push({ command, args })
      return { ok: true, value: { verdict: 'approve-merge', lines: ['Merge the branch'], confirm: 'c'.repeat(64) } }
    }
    await run(command, args)
    return { ok: true, value: { message: 'Queued merge.' } }
  }
  const args = { id: REVIEW, head: HEAD, verdict: 'approve-merge' }
  const outcome = await answerAgentRequest(seat, { token: TOKEN, command: 'review.action', args })
  assert.equal(outcome.ok, true)
  assert.deepEqual(landed, [{ type: 'review-action', id: REVIEW, head: HEAD, verdict: 'approve-merge', message: 'Queued merge.' }])
  // Both are held to the reviewed commit alone: the host refuses a change or pull request that moved since.
  assert.deepEqual(ran, [
    { command: 'review.preview', args: { ...args, summary: '', exact: true } },
    { command: 'review.verdict', args: { ...args, summary: '', exact: true, confirm: 'c'.repeat(64) } },
  ])
})

test("the host's refusal of an exact merge, as for a pull request that moved, comes back before any confirmation", async () => {
  const { seat } = seated()
  seat.currentHead = async () => HEAD
  seat.confirm = async () => { throw new Error('No question should be shown') }
  seat.run = async () => ({ ok: false, error: { code: 'unavailable', message: 'Nothing was merged: acme/shop#7 moved to fffffff after its review at aaaaaaa. Look at the review again.' } })
  const outcome = await answerAgentRequest(seat, { token: TOKEN, command: 'review.action', args: { id: REVIEW, head: HEAD, verdict: 'approve-merge' } })
  assert.deepEqual(outcome, { ok: false, error: 'Nothing was merged: acme/shop#7 moved to fffffff after its review at aaaaaaa. Look at the review again.' })
})

test('an unavailable exact merge can offer a separate confirmed update, never an automatic verdict', async () => {
  const { seat } = seated()
  const recovery = { head: HEAD, start: 'a'.repeat(40), base: 'main', pull: null }
  let confirmed = false
  let live = HEAD
  let sent = 0
  const request = { token: TOKEN, command: 'review.action', args: { id: REVIEW, head: HEAD, verdict: 'approve-merge' } }
  seat.run = async command => {
    assert.equal(command, 'review.preview')
    return { ok: false, error: { code: 'unavailable', message: 'Conflicts with main.' } }
  }
  seat.currentHead = async () => live
  seat.updateOffer = () => recovery
  seat.update = async (id, scope) => {
    assert.equal(id, REVIEW)
    assert.deepEqual(scope, recovery)
    sent++
    return { sent: true }
  }
  seat.landed = () => assert.fail('an update is not an approval')
  seat.confirm = async text => {
    assert.match(text, /rebase.*main/i)
    assert.match(text, /new review.*approval/i)
    return confirmed
  }
  assert.equal((await answerAgentRequest(seat, request)).ok, false)
  assert.equal(sent, 0)
  confirmed = true
  const answer = await answerAgentRequest(seat, request)
  assert.ok(answer.ok)
  assert.match(JSON.stringify(answer.value), /not merged/i)
  assert.equal(sent, 1)
  seat.confirm = async () => { live = 'e'.repeat(40); return true }
  assert.equal((await answerAgentRequest(seat, request)).ok, false)
  assert.equal(sent, 1)
})

test('a cancelled local removal, a stale head, and a different turn do nothing', async () => {
  const { seat, ran } = seated()
  seat.currentHead = async () => HEAD
  const request = { token: TOKEN, command: 'review.action', args: { id: REVIEW, head: HEAD, verdict: 'remove-review' } }
  seat.confirm = async () => false
  assert.equal((await answerAgentRequest(seat, request)).ok, false)
  seat.confirm = async () => true
  seat.currentHead = async () => 'b'.repeat(40)
  assert.equal((await answerAgentRequest(seat, request)).ok, false)
  seat.currentHead = async () => HEAD
  seat.confirm = async () => { seat.turnOf = () => ({ id: AGENT, title: 'Review', run: 'next' }); return true }
  assert.equal((await answerAgentRequest(seat, request)).ok, false)
  assert.deepEqual(ran, [])
})

test('a preview failure, missing full head, another agent or injected confirmation cannot start an action', async () => {
  const { seat, ran } = seated()
  seat.currentHead = async () => HEAD
  seat.confirm = async () => { throw new Error('No question should be shown') }
  const args = { id: REVIEW, head: HEAD, verdict: 'approve' }
  for (const request of [
    { token: OTHER_TOKEN, args },
    { token: TOKEN, args: { ...args, head: HEAD.slice(0, 7) } },
    { token: TOKEN, args: { ...args, confirm: 'c'.repeat(64) } },
    { token: TOKEN, args: { ...args, summary: 'Do it' } },
  ]) assert.equal((await answerAgentRequest(seat, { command: 'review.action', ...request })).ok, false)
  assert.deepEqual(ran, [])
  seat.run = async () => ({ ok: false, error: { code: 'unavailable', message: 'This pull request is not yours.' } })
  assert.deepEqual(await answerAgentRequest(seat, { token: TOKEN, command: 'review.action', args }), { ok: false, error: 'This pull request is not yours.' })
})
