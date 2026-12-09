import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Units } from '#shared/review/assessment.ts'
import type { Review } from '#shared/review/types.ts'
import { useView } from '../src/app/view-store.ts'
import { pressKey, type KeyEffects } from '../src/features/review/keys.ts'
import { discussionMessage, whereInWords } from '#shared/review/notes.ts'
import { useReviewAgent } from '../src/features/review/agent/agent-store.ts'
import { askHobkin, changeAsk, discussWaiting, draftWorkRequest, questionAsk, submitNote, type AskCommand, type PlaceComment } from '../src/features/review/panel/ask.ts'
import { whatMatters } from '../src/features/review/panel/sidebar.ts'
import { toStepUnit } from '../src/features/review/reading/model.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const units = JSON.parse(readFileSync(new URL('../../packages/change-review/skills/change-review/examples/units.json', import.meta.url), 'utf8')) as Units
const review = { ...sample, id: 'change:hobkin:7d02c9', memoryScope: 'host:/home' } as Review

/** A host that opens the review's agent for every ask, and the calls it got. Nothing is sent anywhere. */
function host(answer: (args: { id: string; text?: string }) => { hobkin: string; started: boolean; reopened: boolean; sent: boolean } = (args) => ({ hobkin: 'h1', started: false, reopened: false, sent: args.text != null })) {
  const calls: { name: string; args: { id: string; text?: string } }[] = []
  const command: AskCommand = async (name, args) => {
    calls.push({ name, args })
    return answer(args)
  }
  return { command, calls }
}

/** An open review with the user's attention: the canvas has slid over the chat, and only a sliver of it shows. */
function reviewing() {
  useView.setState({ screen: 'review', canvasEngaged: true })
  useReviewAgent.setState({ agents: {} })
  const memory = createReviewMemory(memoryStorage())
  const session = createSession(review, memory)
  session.connect()
  return { memory, session }
}

/** What the review's agent is told for words asked on a place of the review: where, then the words. */
const told = (about: Parameters<typeof whereInWords>[1], words: string) => `${whereInWords(review, about)}\n${words}`

const chatInView = () => useView.getState().canvasEngaged === false
/** Lets the promises waiting on an answer run. */
const settled = () => new Promise((done) => setTimeout(done, 0))

test("a quick Ask link sends the unit's question, or what would change its level, to the review's agent with the step and the node", async () => {
  const unit = toStepUnit(units.units[0]!)
  const question = questionAsk(unit, unit.questions[0]!)
  assert.equal(question, 'About "round_money changes its rounding mode for every caller, flag on or off": Is half-even rounding meant to apply to existing totals, or only to per-line tax?')
  const change = changeAsk(unit, unit.wouldChange[1]!)
  assert.equal(
    change,
    'About "round_money changes its rounding mode for every caller, flag on or off": the change review says this would leave it shown to work: Also branch on `:per_line_tax_rounding` at `round_money:35`, keeping the old line as the flag-off path. How would we do it?',
  )
  assert.match(changeAsk(unit, unit.wouldChange[0]!), /would leave it not shown by a test: Add a job test/)
  // Words that end without a stop get one, and a unit with no claim is asked about as it is.
  assert.equal(questionAsk({}, { text: 'Who reads the old key' }), 'Who reads the old key.')

  const { session } = reviewing()
  session.getState().goTo(4)
  const step = review.story[4]!
  // The step has two nodes in focus, and the code panel shows the second.
  const shown = step.focus[1]!
  const { command, calls } = host()

  // A link in the code panel names the node whose code is shown.
  assert.equal(await askHobkin(session, command, question, { node: shown }), true)
  assert.deepEqual(calls, [{ name: 'review.discuss', args: { id: review.id, text: told({ step: step.id, target: { kind: 'node', node: shown } }, question) } }])
  // Otherwise the node the reviewer is on: the one they pointed at, else the first in focus. Its words are trimmed.
  assert.equal(await askHobkin(session, command, '  Why here?  '), true)
  assert.deepEqual(calls.at(-1)?.args, { id: review.id, text: told({ step: step.id, target: { kind: 'node', node: step.focus[0]! } }, 'Why here?') })
  assert.deepEqual(session.getState().asks.map((ask) => [ask.text, ask.state]), [[question, 'taken'], ['Why here?', 'taken']])
})

test("a message from the review opens the review's agent beside it and leaves hobkin's chat where it is, and nothing without words does", async () => {
  const { session } = reviewing()
  const { command, calls } = host()
  assert.equal(await askHobkin(session, command, '   '), false)
  assert.equal(calls.length, 0)
  assert.equal(useReviewAgent.getState().of(review.id).open, false, 'nothing went, so nothing opens')

  assert.equal(await askHobkin(session, command, 'Is this safe?'), true)
  assert.deepEqual(useReviewAgent.getState().of(review.id), { hobkin: 'h1', open: true, busy: false, error: null })
  // The user, 2026-12-03: "the main hobkin is bad for this, and the moving experience of jumping to left and keeping it up is the worst".
  assert.equal(chatInView(), false, "hobkin's chat stays covered: the review's own agent answers")
})

test("a message the review's agent cannot take says why, and the agent shows beside the review with the reason", async () => {
  const { session } = reviewing()
  const failing: AskCommand = async () => {
    throw new Error('hobkin is not running.')
  }
  const reasons: string[] = []
  assert.equal(await askHobkin(session, failing, 'Is this safe?', { onError: (why) => reasons.push(why) }), false)
  assert.deepEqual(session.getState().asks.map(({ text, state, error }) => ({ text, state, error })), [{ text: 'Is this safe?', state: 'failed', error: 'hobkin is not running.' }])
  assert.deepEqual(reasons, ['hobkin is not running.'])
  assert.deepEqual(useReviewAgent.getState().of(review.id), { hobkin: null, open: true, busy: false, error: 'hobkin is not running.' })
})

test("a quick link in what matters sends its words to the review's agent with the step and the node", async () => {
  const { session } = reviewing()
  session.getState().goTo(4)
  const step = review.story[4]!
  const matters = whatMatters(review, { story: '', summary: { level: 'high', critical: false, needsYou: 1, worthALook: 0, safe: 0, storyBy: 'host', at: '' }, units }, review.story, [])
  const words = matters.units[0]!.asks
  const { command, calls } = host()

  assert.equal(await askHobkin(session, command, words), true)
  assert.deepEqual(calls, [{ name: 'review.discuss', args: { id: review.id, text: told({ step: step.id, target: { kind: 'node', node: step.focus[0]! } }, words) } }])
  assert.equal(chatInView(), false)
})

test("a comment written in the review's input is kept on what the reviewer is on, nothing goes to the agent, and the keyboard goes back to the review", async () => {
  const { memory, session } = reviewing()
  session.getState().goTo(4)
  const step = review.story[4]!
  const { command, calls } = host()
  const send = (text: string, onError?: (reason: string) => void, about?: Parameters<typeof whereInWords>[1]) => askHobkin(session, command, text, { onError, about })

  session.getState().startNote('comment')
  memory.getState().setDraft(review, { intent: 'comment', text: 'Name it after what it holds.' })
  assert.equal(await submitNote(session, memory, send), 'review')
  assert.deepEqual(session.getState().notes.map((note) => [note.step, note.intent, note.text, note.sent ?? null]), [[step.id, 'comment', 'Name it after what it holds.', null]])
  assert.equal(calls.length, 0)
  assert.equal(chatInView(), false, 'a comment waits for the verdict, so the review keeps the room')
  assert.equal(session.getState().editor, null)
  assert.equal(memory.getState().of(review).draft, null)
})

test("a question asked in the review's input goes to the review's agent with where it was asked, and the keyboard stays in the input", async () => {
  const { memory, session } = reviewing()
  session.getState().goTo(4)
  const step = review.story[4]!
  const { command, calls } = host()
  const send = (text: string, onError?: (reason: string) => void, about?: Parameters<typeof whereInWords>[1]) => askHobkin(session, command, text, { onError, about })

  session.getState().startNote('question', { ask: true })
  memory.getState().setDraft(review, { intent: 'question', text: '  Why is this safe?  ' })
  assert.equal(await submitNote(session, memory, send), 'input')
  // The question is about what the note is on: here the step, as nothing on it was chosen.
  assert.deepEqual(calls, [{ name: 'review.discuss', args: { id: review.id, text: told({ step: step.id, target: { kind: 'step' } }, 'Why is this safe?') } }])
  assert.equal(chatInView(), false)
  // Once the agent has it, the question leaves the review: the agent answers it in its own conversation.
  assert.deepEqual(memory.getState().notesOf(review), [])
  assert.equal(session.getState().counts.steps[step.id], undefined)
  // The input is empty and ready for the next question, about the same place.
  assert.deepEqual(memory.getState().of(review).draft, {
    intent: 'question',
    text: '',
    binding: {
      id: review.id,
      layer: review.change.item,
      head: review.change.head,
      snapshot: review.snapshot,
      step: step.id,
      target: { kind: 'step' },
    },
  })
  assert.deepEqual(session.getState().editor, { step: step.id, target: { kind: 'step' }, ask: true })
})

test("a question to discuss is kept for the agent with the comments: nothing goes yet, and the keyboard goes back to the review", async () => {
  const { memory, session } = reviewing()
  session.getState().goTo(4)
  const step = review.story[4]!
  const { command, calls } = host()
  const send = (text: string) => askHobkin(session, command, text)

  session.getState().startNote('question')
  memory.getState().setDraft(review, { intent: 'question', text: 'Why a lock and not a retry?' })
  assert.equal(await submitNote(session, memory, send), 'review')

  assert.deepEqual(session.getState().notes.map((note) => [note.step, note.intent, note.text, note.sent ?? null]), [[step.id, 'question', 'Why a lock and not a retry?', null]])
  assert.equal(calls.length, 0)
  assert.equal(chatInView(), false)
  assert.equal(session.getState().editor, null)
})

test("C writes a comment, D a question to discuss with the agent, and H a question asked of the review's agent at once", () => {
  const { session } = reviewing()
  const effects: KeyEffects = { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} }
  const press = (key: string) => pressKey(session.getState(), { key, shift: false, alt: false }, effects)
  const modeAfter = (key: string) => {
    press(key)
    const { editor } = session.getState()
    session.getState().closeEditor()
    return editor?.ask === true ? 'ask' : 'kept'
  }

  assert.deepEqual(['c', 'n', 'd', 'h', 'H'].map(modeAfter), ['kept', 'kept', 'kept', 'ask', 'ask'])
})

test("a question the review's agent cannot take waits as a question not asked yet, and so does one where hobkin is not connected", async () => {
  const { memory, session } = reviewing()
  const failing: AskCommand = async () => {
    throw new Error('hobkin is not running.')
  }
  session.getState().startNote('question', { ask: true })
  memory.getState().setDraft(review, { intent: 'question', text: 'Is this tested?' })
  assert.equal(await submitNote(session, memory, (text) => askHobkin(session, failing, text)), 'input')
  assert.deepEqual(session.getState().notes.map((note) => [note.intent, note.text, note.sent ?? null]), [['question', 'Is this tested?', null]])
  assert.equal(session.getState().asks.at(-1)?.error, 'hobkin is not running.')

  // A sample review has no hobkin to send to: the question is kept, and the keyboard goes back to the review.
  useView.setState({ canvasEngaged: true })
  session.getState().startNote('question', { ask: true })
  memory.getState().setDraft(review, { intent: 'question', text: 'And this one?' })
  assert.equal(await submitNote(session, memory, null), 'review')
  assert.deepEqual(session.getState().notes.map((note) => [note.text, note.sent ?? null]), [['Is this tested?', null], ['And this one?', null]])
  assert.equal(chatInView(), false)
})

test('editing a pending question keeps the new words without sending it', async () => {
  const { memory, session } = reviewing()
  const { command, calls } = host()
  const asked = memory.getState().addNote(review, { step: review.story[0]!.id, target: { kind: 'step' }, intent: 'question', text: 'Why?' })!
  session.getState().editNote(asked.id)
  memory.getState().setDraft(review, { intent: 'question', text: 'Why here?', editing: asked.id })
  assert.equal(await submitNote(session, memory, (text) => askHobkin(session, command, text)), 'review')
  assert.deepEqual(session.getState().notes.map((note) => [note.text, note.sent]), [['Why here?', undefined]])
  assert.equal(calls.length, 0)
})

test("⌘D hands the questions that wait to the review's agent in one message, they leave the review once it has them, and it opens with none", async () => {
  const { memory, session } = reviewing()
  const { command, calls } = host()
  // With nothing waiting, the agent opens beside the review with nothing said: it reads the review by itself.
  assert.equal(await discussWaiting(session, memory, command), true)
  assert.deepEqual(calls, [{ name: 'review.discuss', args: { id: review.id } }])
  assert.equal(useReviewAgent.getState().of(review.id).open, true)

  const first = memory.getState().addNote(review, { step: review.story[2]!.id, target: { kind: 'step' }, intent: 'question', text: 'Why a lock?' })!
  const second = memory.getState().addNote(review, { step: review.story[1]!.id, target: { kind: 'step' }, intent: 'question', text: 'Who calls this?' })!
  memory.getState().addNote(review, { step: review.story[1]!.id, target: { kind: 'step' }, intent: 'comment', text: 'Rename it.' })
  const notes = memory.getState().notesOf(review)
  assert.equal(await discussWaiting(session, memory, command), true)
  // The questions in the story's order, each with where it was asked; the comment waits for the verdict.
  assert.deepEqual(calls.at(-1), { name: 'review.discuss', args: { id: review.id, text: discussionMessage(review, notes)! } })
  // Once the agent has them, the questions leave the review (the user, 2026-12-04: answered, they "make no sense being part
  // of the review anymore"); the comment stays for the verdict.
  assert.deepEqual(memory.getState().notesOf(review).map((note) => [note.intent, note.text]), [['comment', 'Rename it.']])
  assert.ok(first.id && second.id)
  // Asked once: nothing waits now, so the next ⌘D only opens the agent.
  assert.equal(await discussWaiting(session, memory, command), true)
  assert.deepEqual(calls.at(-1), { name: 'review.discuss', args: { id: review.id } })
})

test("questions the review's agent could not take still wait", async () => {
  const { memory, session } = reviewing()
  const failing: AskCommand = async () => {
    throw new Error('The host is restarting.')
  }
  memory.getState().addNote(review, { step: review.story[2]!.id, target: { kind: 'step' }, intent: 'question', text: 'Why a lock?' })
  assert.equal(await discussWaiting(session, memory, failing), false)
  assert.deepEqual(memory.getState().notesOf(review).map((note) => note.sent ?? null), [null])
  assert.equal(useReviewAgent.getState().of(review.id).error, 'The host is restarting.')
})

test('working through PR drafts uses both authors’ unsent comments, never questions or sent notes, only for own PRs', () => {
  const pull = { ...review, id: 'pr:me/project/1' }
  const note = {
    id: 'draft',
    step: review.story[0]!.id,
    target: { kind: 'step' } as const,
    intent: 'comment' as const,
    author: 'hobkin' as const,
    text: 'Fix the first issue.',
    at: 1,
  }
  const notes = [
    note,
    { ...note, id: 'mine', author: 'user' as const, text: 'Fix the second issue.' },
    { ...note, id: 'asked', intent: 'question' as const, text: 'Not a fix.' },
    { ...note, id: 'sent', sent: 2, text: 'Already sent.' },
  ]
  const owner = { author: 'me', mine: true }
  const request = draftWorkRequest(pull, notes, { owner })
  assert.ok(request)
  assert.match(request, /Fix the first issue\./)
  assert.match(request, /Fix the second issue\./)
  assert.match(request, /Do not push or post/)
  assert.doesNotMatch(request, /Not a fix|Already sent/)
  assert.equal(draftWorkRequest(pull, notes, null), null)
  assert.equal(draftWorkRequest(pull, notes, { owner: { ...owner, mine: false } }), null)
  assert.equal(draftWorkRequest(review, notes, { owner }), null)
  assert.equal(draftWorkRequest(pull, [], { owner }), null)
  assert.match(draftWorkRequest(review, notes, { pr: 'https://github.com/me/project/pull/1' })!, /Fix the first issue/)
})

test("a comment just kept is placed by hobkin on the line it is about, in tidied words, unless it changed meanwhile; questions and edits are not placed", async () => {
  const { memory, session } = reviewing()
  session.getState().goTo(4)
  const asked: string[] = []
  let answer: (() => void) | null = null
  const line = { kind: 'lines' as const, fileId: 'src/cli/runtime.mjs', side: 'added' as const, startLine: 548, endLine: 548, hash: 'h548' }
  const place: PlaceComment = async (note) => {
    asked.push(note.text)
    await new Promise<void>((done) => (answer = done))
    return { target: line, text: 'Name the field after what it holds.' }
  }

  session.getState().startNote('comment')
  memory.getState().setDraft(review, { intent: 'comment', text: 'name the field after what it hold' })
  assert.equal(await submitNote(session, memory, null, place), 'review', 'the keyboard goes back to the review at once, while hobkin places it')
  assert.deepEqual(asked, ['name the field after what it hold'])
  answer!()
  await settled()
  assert.deepEqual(memory.getState().notesOf(review).map((note) => [note.intent, note.text, note.target]), [['comment', 'Name the field after what it holds.', line]])

  // A comment the user changed before hobkin answered keeps the user's change.
  session.getState().startNote('comment')
  memory.getState().setDraft(review, { intent: 'comment', text: 'second thought' })
  await submitNote(session, memory, null, place)
  const kept = memory.getState().notesOf(review).at(-1)!
  memory.getState().editNote(review, kept.id, { text: 'second thought, changed' })
  answer!()
  await settled()
  assert.equal(memory.getState().notesOf(review).at(-1)!.text, 'second thought, changed')
  assert.deepEqual(memory.getState().notesOf(review).at(-1)!.target, kept.target)

  // Questions are for the agent, and are never placed.
  session.getState().startNote('question')
  memory.getState().setDraft(review, { intent: 'question', text: 'Why here?' })
  await submitNote(session, memory, null, place)
  assert.deepEqual(asked, ['name the field after what it hold', 'second thought'])
})
