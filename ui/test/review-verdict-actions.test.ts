import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { IDLE_STATUS } from '#shared/review/status.ts'
import type { Review } from '../../shared/review/types.ts'
import type { Verdict } from '../../shared/review/verdict.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { reviewRemedy, CONFIRM_MS, createPanelFailure, createVerdictChoices, forcePushForFailure, heldDown, matchesAgentAction, sendsComments, suggestionNote, VERDICT_CHOICES, verdictChoices, verdictComments, verdictKind, type FailureRequest, type VerdictCommands, type VerdictOutcome } from '../src/features/review/verdict.ts'

const CHANGE = 'change:hobkin:7d02c9'
const PULL = 'pr:acme/shop/482'
const TOKEN: Record<Verdict, string> = { approve: 'a'.repeat(64), 'approve-merge': 'b'.repeat(64), 'request-changes': 'c'.repeat(64), comment: 'd'.repeat(64), discard: 'e'.repeat(64), 'discard-branch': 'f'.repeat(64) }
/** The commit of the review on screen, and a newer one its change has moved to since. */
const SHOWN = '7d02c99f8c61be4291e0c2046d29787cbc1c010a'
const NEWER = 'f'.repeat(40)

/** A fake host that shows each verdict and then does it, in its own words. Nothing is posted anywhere. */
const host = (name: string, args: any) => (name === 'review.preview' ? { verdict: args.verdict, lines: [`What ${args.verdict} does.`], confirm: TOKEN[args.verdict as Verdict] } : { message: `Done: ${args.verdict}` })

/** The review panel's verdict buttons over a fake host, and every call they made. */
function panel(id: string, answer: (name: string, args: any) => unknown, wiring: { comments?: () => string[]; markSent?: (ids: readonly string[]) => void; landed?: (verdict: VerdictOutcome, message: string) => void } = {}) {
  const calls: { name: string; args: unknown }[] = []
  const command = (async (name: string, args: unknown) => {
    calls.push({ name, args })
    return answer(name, args)
  }) as VerdictCommands
  const choices = createVerdictChoices({ id, head: SHOWN, command, saveNotes: async () => void calls.push({ name: 'save', args: null }), current: () => true, ...wiring })
  return { choices, calls }
}

test('a new head asks for a fresh review; a current conflict or base update offers rebase and review only to its owner', () => {
  const base = 'e'.repeat(40)
  const review = { id: PULL, change: { head: SHOWN, base } }
  const status = { ...IDLE_STATUS(PULL), state: 'ready' as const, head: SHOWN, startsAt: base, owner: { mine: true, author: 'me' }, code: { conflict: true, behind: 1, base: 'main' } }
  assert.equal(reviewRemedy(review, status)?.kind, 'update')
  assert.equal(reviewRemedy(review, { ...status, code: { ...status.code, conflict: false } })?.kind, 'update')
  assert.equal(reviewRemedy(review, { ...status, head: NEWER })?.kind, 'review')
  assert.equal(reviewRemedy(review, { ...status, startsAt: NEWER })?.kind, 'review')
  assert.equal(reviewRemedy(review, { ...status, phase: 'reading' }), null)
  assert.equal(reviewRemedy(review, { ...status, owner: { mine: false, author: 'them' } }), null)
  assert.equal(reviewRemedy(review, { ...status, mergeAsked: { state: 'waiting', at: 'now' } }), null)
  assert.equal(reviewRemedy(review, { ...status, code: { ...status.code, conflict: false, behind: 0 } }), null)
})

test('a merge that switches branches needs its dedicated confirmation, not another merge key', async () => {
  const keepEditsOn = 'local-edits/abc'
  const { choices, calls } = panel(CHANGE, (name, args) => ({ ...host(name, args), keepEditsOn }))
  await choices.press('approve-merge')
  const shown = choices.getState().preview!
  await choices.press('approve-merge')
  await choices.confirm()
  assert.deepEqual(calls.map(call => call.name), ['save', 'review.preview'])
  choices.cancel()
  await choices.press('approve-merge')
  await choices.confirm(shown)
  assert.equal(calls.length, 4, 'a replaced button cannot confirm another preview')
  await choices.confirm(choices.getState().preview!)
  assert.deepEqual(calls.at(-1), { name: 'review.verdict', args: { id: CHANGE, verdict: 'approve-merge', head: SHOWN, summary: '', confirm: TOKEN['approve-merge'], keepEditsOn } })
  choices.dispose()
})

test('the panel reports both host failure paths with the attempted head and never infers confirmation', async () => {
  for (const id of [CHANGE, PULL]) for (const phase of ['preview', 'confirmed'] as const) {
    const messages: string[] = []
    const failures: FailureRequest[] = []
    const landed: string[] = []
    const attempted: string[] = []
    const review = { head: SHOWN }
    const failed = createPanelFailure(verdictKind(id), review.head, (failure) => failures.push(failure), async (message) => { messages.push(message); return true })
    const choices = createVerdictChoices({
      id, head: review.head, current: () => true, saveNotes: async () => {}, failed,
      landed: (done) => { landed.push(done) },
      command: (async (name, args) => {
        assert.ok('head' in args && args.head)
        attempted.push(args.head)
        review.head = NEWER
        if (name === 'review.preview' && phase === 'confirmed') return host(name, args)
        throw new Error('Required checks unavailable')
      }) as VerdictCommands,
    })
    await choices.press('approve-merge')
    if (phase === 'confirmed') await choices.press('approve-merge')
    assert.deepEqual(attempted, phase === 'preview' ? [SHOWN] : [SHOWN, SHOWN])
    assert.equal(choices.getState().error, 'Required checks unavailable')
    assert.deepEqual(landed, [])
    assert.deepEqual(messages, [])
    assert.equal(failures.length, 1)
    const failure = failures[0]!
    await Promise.all([failure.ask(failure.words), failure.ask(failure.words)])
    await failure.ask(failure.words)
    assert.equal(messages.length, 1)
    assert.match(messages[0]!, new RegExp(`Approve and merge \\(${phase === 'preview' ? 'preview only, not confirmed' : 'confirmed'}, commit ${SHOWN}\\)`))
    assert.match(messages[0]!, /Problem: Required checks unavailable/)
  }
  const messages: string[] = []
  const send = async (message: string) => { messages.push(message); return true }
  const failures: FailureRequest[] = []
  const show = (failure: FailureRequest) => failures.push(failure)
  await createPanelFailure('pull', SHOWN, show, send)('approve-merge', 'Unknown phase', undefined)
  await createPanelFailure('pull', undefined, show, send)('approve-merge', 'Unknown head', 'confirmed')
  for (const failure of failures) await failure.ask(failure.words)
  for (const message of messages) assert.match(message, /not confirmed/)
  assert.match(messages[1]!, /commit unknown/)
})

test('only an approval or merge failure on the current owned source branch offers a force push', async () => {
  const review = { id: CHANGE, change: { branch: 'fix/billing', head: SHOWN, base: 'a'.repeat(40) } }
  const status = { ...IDLE_STATUS(CHANGE), state: 'ready' as const, head: SHOWN, code: { base: 'main', conflict: false, behind: 0 } }
  const error = 'The folder has uncommitted changes in files this merge touches, so nothing changed.'
  const failures: FailureRequest[] = []
  const failed = createPanelFailure('change', SHOWN, item => failures.push(item), async () => assert.fail('no implicit send'))
  for (const verdict of ['approve', 'approve-merge', 'discard-branch', 'request-changes'] as const) {
    await failed(verdict, error, 'confirmed')
    const failure = failures.pop()!
    const request = forcePushForFailure(review, status, failure, error)
    if (verdict === 'approve' || verdict === 'approve-merge') {
      assert.deepEqual(request?.forcePush, { branch: 'fix/billing', verdict, error })
      assert.equal(request?.head, SHOWN)
    } else assert.equal(request, null)
    for (const patch of [{ head: NEWER }, { stale: true }, { owner: { author: 'someone', mine: false } }, { code: { ...status.code, base: 'fix/billing' } }]) {
      assert.equal(forcePushForFailure(review, { ...status, ...patch }, failure, error), null)
    }
    assert.equal(forcePushForFailure(review, status, failure, null), null)
  }
})

test("approve and approve-and-merge reach the host's verdict", async () => {
  for (const verdict of ['approve', 'approve-merge'] as const) {
    const lines = verdict === 'approve' ? ['Push hobkin/7d02c9 at 7d02c99 to acme/hobkin on GitHub, as you.', 'Nothing is merged.'] : ['Merge it into main.', 'At commit 7d02c99.']
    const { choices, calls } = panel(CHANGE, (name, args) => (name === 'review.preview' ? { verdict: args.verdict, lines, confirm: TOKEN[verdict] } : { message: `Done: ${args.verdict}` }))

    // The first yes saves the notes and asks the host what the verdict will do. Nothing is done yet.
    await choices.choose(verdict)
    assert.deepEqual(calls, [{ name: 'save', args: null }, { name: 'review.preview', args: { id: CHANGE, verdict, summary: '', head: SHOWN } }])
    assert.deepEqual(choices.getState().preview?.lines, lines)

    // The second yes sends the token the host answered, and the host's own words come back.
    await choices.confirm()
    assert.deepEqual(calls.at(-1), { name: 'review.verdict', args: { id: CHANGE, verdict, summary: '', confirm: TOKEN[verdict], head: SHOWN } })
    assert.equal(calls.filter(({ name }) => name === 'review.verdict').length, 1)
    assert.equal(choices.getState().message, `Done: ${verdict}`)
    assert.equal(choices.getState().preview, null)
  }

  // A verdict the host cannot do says why, and nothing is sent.
  const refused = panel(CHANGE, (name) => {
    if (name === 'review.preview') throw new Error('This change has no branch to push.')
    return { message: 'Should not happen' }
  })
  await refused.choices.choose('approve')
  await refused.choices.confirm()
  assert.equal(refused.choices.getState().error, 'This change has no branch to push.')
  assert.equal(refused.calls.some(({ name }) => name === 'review.verdict'), false)

  // So does one the host refuses at the last moment.
  const moved = panel(CHANGE, (name, args) => {
    if (name === 'review.verdict') throw new Error('What would be sent has changed since it was shown. Look at it again before sending.')
    return host(name, args)
  })
  await moved.choices.choose('approve-merge')
  await moved.choices.confirm()
  assert.match(moved.choices.getState().error ?? '', /changed since it was shown/)
})

test("Request changes on a change, and a pull request's Approve, Publish comments and Request changes, are the host's verdict too, shown before they go", async () => {
  const choices: [string, Verdict][] = [[CHANGE, 'request-changes'], [PULL, 'approve'], [PULL, 'comment'], [PULL, 'request-changes']]
  for (const [id, verdict] of choices) {
    const panelFor = panel(id, host)
    await panelFor.choices.choose(verdict)
    assert.deepEqual(panelFor.calls, [{ name: 'save', args: null }, { name: 'review.preview', args: { id, verdict, summary: '', head: SHOWN } }], `${id} ${verdict} is shown first`)
    await panelFor.choices.confirm()
    assert.deepEqual(panelFor.calls.at(-1), { name: 'review.verdict', args: { id, verdict, summary: '', confirm: TOKEN[verdict], head: SHOWN } })
    assert.equal(panelFor.choices.getState().message, `Done: ${verdict}`)
  }
})

test('a verdict is for the commit on screen: both yeses name it, and a host that holds a newer one refuses and says why', async () => {
  // A host that holds the review of `held`, and refuses a yes for any other commit, as the host does.
  const moved = 'This review is for commit 7d02c99; the change has moved to fffffff. Rebuild the review and look again.'
  let held = SHOWN
  const { choices, calls } = panel(CHANGE, (name, args) => {
    if ((args as { head?: string }).head !== held) throw new Error(moved)
    return host(name, args)
  })
  const heads = () => calls.flatMap(({ name, args }) => (name === 'save' ? [] : [[name, (args as { head?: string }).head]]))

  // Both yeses name the commit of the review on screen.
  await choices.choose('approve-merge')
  await choices.confirm()
  assert.deepEqual(heads(), [['review.preview', SHOWN], ['review.verdict', SHOWN]])
  assert.equal(choices.getState().message, 'Done: approve-merge')

  // The change moved on and the host prepared its review again: the first yes is refused, and the panel says why.
  held = NEWER
  await choices.choose('approve-merge')
  assert.deepEqual([choices.getState().error, choices.getState().preview], [moved, null])

  // It moves between the two yeses: the second is refused, and nothing is done.
  held = SHOWN
  await choices.choose('request-changes')
  assert.ok(choices.getState().preview)
  held = NEWER
  await choices.confirm()
  assert.equal(choices.getState().error, moved)
  assert.equal(choices.getState().preview, null)
  assert.deepEqual(heads().slice(2), [['review.preview', SHOWN], ['review.preview', SHOWN], ['review.verdict', SHOWN]], 'every ask names the commit on screen, never the newer one')
})

test('holding Enter never gives the second yes: a held key goes on as repeats, and only a key pressed anew presses the yes', () => {
  // Enter on a choice asks what it will do, and is still down when the yes takes the keyboard: it goes on as repeats.
  assert.equal(heldDown({ key: 'Enter', repeat: true }), true)
  // So is Space, held while the choice was clicked: with its repeats stopped, letting it go presses nothing.
  assert.equal(heldDown({ key: ' ', repeat: true }), true)
  // Let go and pressed again, either presses the yes, as it presses any button.
  assert.equal(heldDown({ key: 'Enter', repeat: false }), false)
  assert.equal(heldDown({ key: ' ', repeat: false }), false)
  // Every other key is left to the review, held or not: Escape steps back from the yes, A asks again.
  for (const key of ['Escape', 'a', 'x']) assert.equal(heldDown({ key, repeat: true }), false)
})

test('the comments a verdict takes are marked sent once the host has done it, so they never go twice', async () => {
  const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
  const review = { ...sample, id: CHANGE }
  const memory = createReviewMemory(memoryStorage())
  const step = review.story[1]!.id
  const comment = memory.getState().addNote(review, { step, target: { kind: 'step' }, intent: 'comment', text: 'Name it after what it holds.' })!
  const question = memory.getState().addNote(review, { step, target: { kind: 'step' }, intent: 'question', text: 'Why here?' })!
  const unsent = () => memory.getState().notesOf(review).filter((note) => note.intent === 'comment' && note.sent == null).map((note) => note.id)
  const wiring = { comments: unsent, markSent: (ids: readonly string[]) => memory.getState().markSent(review, ids, 50) }
  const sentAt = (id: string) => memory.getState().notesOf(review).find((note) => note.id === id)?.sent

  // Approving a finished change takes no comment with it: they wait for the fixes.
  const approve = panel(CHANGE, host, wiring)
  await approve.choices.choose('approve')
  await approve.choices.confirm()
  assert.equal(sentAt(comment.id), undefined)

  // A verdict the host refuses at the last moment sends nothing, so nothing is marked.
  const refused = panel(
    CHANGE,
    (name, args) => {
      if (name === 'review.verdict') throw new Error('What would be sent has changed since it was shown.')
      return host(name, args)
    },
    wiring,
  )
  await refused.choices.choose('request-changes')
  await refused.choices.confirm()
  assert.equal(sentAt(comment.id), undefined)

  // Sending the fixes marks the comment it carried, and not the question, which is Hobkin's to answer.
  const fixes = panel(CHANGE, host, wiring)
  await fixes.choices.choose('request-changes')
  await fixes.choices.confirm()
  assert.deepEqual([sentAt(comment.id), sentAt(question.id)], [50, undefined])
  assert.deepEqual(unsent(), [])
})

test('a verdict is confirmed in place: the first click shows what it does, a second within ten seconds does it, and after ten it goes back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const landed: [VerdictOutcome, string][] = []
  const { choices, calls } = panel(CHANGE, host, { landed: (verdict, message) => void landed.push([verdict, message]) })
  const asked = (name: string) => calls.filter((call) => call.name === name).length

  // The first click asks the host what it will do, and the button waits for the second.
  await choices.press('approve-merge')
  assert.equal(choices.armed(), 'approve-merge')
  assert.deepEqual(choices.getState().preview?.lines, ['What approve-merge does.'])
  assert.equal(CONFIRM_MS, 10_000)
  t.mock.timers.tick(CONFIRM_MS - 1)
  assert.equal(choices.armed(), 'approve-merge')
  // Ten seconds without it, and the button goes back. A click then asks again; it never merges.
  t.mock.timers.tick(1)
  assert.deepEqual([choices.armed(), choices.getState().preview], [null, null])
  await choices.press('approve-merge')
  assert.deepEqual([asked('review.preview'), asked('review.verdict')], [2, 0])

  // Escape, or the keyboard leaving the buttons, takes it back the same way.
  choices.cancel()
  assert.equal(choices.armed(), null)

  // A click on another choice while one waits shows that one instead.
  await choices.press('approve-merge')
  await choices.press('approve')
  assert.equal(choices.armed(), 'approve')
  assert.equal(asked('review.verdict'), 0)

  // The second click within ten seconds sends the token the host gave, for the commit on screen, and the review hears it landed.
  t.mock.timers.tick(CONFIRM_MS - 1)
  await choices.press('approve')
  assert.deepEqual(calls.at(-1), { name: 'review.verdict', args: { id: CHANGE, verdict: 'approve', summary: '', confirm: TOKEN.approve, head: SHOWN } })
  assert.deepEqual(landed, [['approve', 'Done: approve']])
  assert.equal(choices.armed(), null)
  t.mock.timers.tick(CONFIRM_MS)
  assert.equal(asked('review.verdict'), 1)

  // A verdict the host refuses at the last moment never lands.
  const refused = panel(CHANGE, (name, args) => {
    if (name === 'review.verdict') throw new Error('What would be sent has changed since it was shown.')
    return host(name, args)
  }, { landed: (verdict, message) => void landed.push([verdict, message]) })
  await refused.choices.press('approve-merge')
  await refused.choices.press('approve-merge')
  assert.match(refused.choices.getState().error ?? '', /changed since it was shown/)
  assert.equal(landed.length, 1)
})

test('a pull request is approved and merged, approved, asked for changes or commented on; a finished change approved and merged, approved or sent back to its agent', () => {
  assert.deepEqual(VERDICT_CHOICES.pull.map(({ verdict }) => verdict), ['approve-merge', 'approve', 'request-changes', 'comment', 'discard', 'discard-branch'])
  assert.deepEqual(VERDICT_CHOICES.change.map(({ verdict }) => verdict), ['approve-merge', 'approve', 'request-changes', 'discard', 'discard-branch'])
  // Its key chooses it in Submit. The two discards have none, so neither is ever one slip away.
  assert.deepEqual(VERDICT_CHOICES.pull.map(({ keys }) => keys ?? null), ['M', 'A', 'R', 'P', null, null])
  assert.deepEqual(VERDICT_CHOICES.change.map(({ label }) => label), ['Approve and merge', 'Approve', 'Request changes', 'Remove', 'Remove and delete branch'])
  assert.deepEqual([verdictKind(PULL), verdictKind(CHANGE)], ['pull', 'change'])
})

test("on someone else's pull request Approve, Publish comments and Request changes are offered, with why; on the user's own every choice, with Merge when authored by the signed-in GitHub user", () => {
  const verdicts = (id: string, owner?: { author: string | null; mine: boolean; viewer?: string | null }) => verdictChoices(id, owner).choices.map(({ verdict }) => verdict)
  const firstLabel = (id: string, owner?: { author: string | null; mine: boolean; viewer?: string | null }) => verdictChoices(id, owner).choices[0]?.label
  assert.deepEqual(verdicts(PULL, { author: 'dev', mine: true, viewer: 'Dev' }), ['approve-merge', 'approve', 'request-changes', 'comment', 'discard', 'discard-branch'])
  assert.equal(firstLabel(PULL, { author: 'dev', mine: true, viewer: 'Dev' }), 'Merge')
  assert.equal(firstLabel(PULL, { author: 'helper-bot[bot]', mine: true, viewer: 'Dev' }), 'Approve and merge', 'an agent-authored PR still gets approved before merging')
  assert.equal(firstLabel('pr:corp:acme/shop/7', { author: 'dev', mine: true, viewer: 'dev' }), 'Approve and merge', 'named code hosts keep their merge action unchanged')
  assert.equal(firstLabel(PULL, { author: 'dev', mine: true }), 'Approve and merge', 'without verified viewer evidence it does not claim self-authorship')
  assert.equal(firstLabel(PULL, { author: 'dev', mine: true, viewer: null }), 'Approve and merge')
  assert.deepEqual(verdicts(PULL, { author: 'dev', mine: false, viewer: 'me' }), ['approve', 'request-changes', 'comment'])
  assert.deepEqual(verdicts(PULL), ['approve', 'request-changes', 'comment'], 'a review from before it was recorded reads as someone else’s')
  assert.equal(verdictChoices(PULL, { author: 'dev', mine: false }).why, 'This pull request is by dev: merging or closing it is left to them.')
  assert.equal(verdictChoices(PULL).why, 'Merging or closing this pull request is left to its author.')
  assert.equal(verdictChoices(PULL, { author: 'dev', mine: true, viewer: 'dev' }).why, null)
  assert.deepEqual(verdicts(CHANGE), ['approve-merge', 'approve', 'request-changes', 'discard', 'discard-branch'])
  assert.equal(firstLabel(CHANGE), 'Approve and merge')
  assert.equal(verdictChoices(CHANGE).why, null)
})

test("a pull request's verdict takes every comment, the user's and those the review's agent kept; a finished change's Request changes takes the user's questions too", () => {
  const base = { step: 's1', target: { kind: 'step' as const }, at: 1 }
  const notes = [
    { ...base, id: 'mine', intent: 'comment' as const, author: 'user' as const, text: 'Mine.' },
    { ...base, id: 'hobkins', intent: 'comment' as const, author: 'hobkin' as const, text: "Hobkin's." },
    { ...base, id: 'asked', intent: 'question' as const, author: 'user' as const, text: 'Why?' },
    { ...base, id: 'gone', intent: 'comment' as const, author: 'user' as const, text: 'Sent.', sent: 5 },
  ]
  assert.deepEqual(verdictComments(PULL, notes), ['mine', 'hobkins'])
  assert.deepEqual(verdictComments(CHANGE, notes), ['mine', 'hobkins', 'asked'])
})

test("a grammar suggestion is taken in by the user's own comment that says what it corrects, and by no other note", () => {
  const base = { step: 's1', target: { kind: 'step' as const }, at: 1 }
  const notes = [
    { ...base, id: 'hobkins', intent: 'comment' as const, author: 'hobkin' as const, text: 'rename it' },
    { ...base, id: 'gone', intent: 'comment' as const, author: 'user' as const, text: 'rename it', sent: 5 },
    { ...base, id: 'asked', intent: 'question' as const, author: 'user' as const, text: 'rename it' },
    { ...base, id: 'mine', intent: 'comment' as const, author: 'user' as const, text: 'rename it  ' },
  ]
  assert.equal(suggestionNote(notes, 'rename it')?.id, 'mine')
  assert.equal(suggestionNote(notes, 'this dont handle the retry'), undefined, 'the body is more than one note: it is only shown')
})

test('Remove comes after every yes for a finished change and for a pull request, shown before it goes, and takes no comments with it', async () => {
  for (const [id, kind] of [[CHANGE, 'change'], [PULL, 'pull']] as const) {
    const no = VERDICT_CHOICES[kind].at(-2)!
    assert.deepEqual([no.verdict, no.label, no.keys], ['discard', 'Remove', undefined], `${kind}: it comes after the yeses and no single key gives it`)

    const sent: string[][] = []
    const { choices, calls } = panel(id, host, { comments: () => ['n1'], markSent: (ids) => sent.push([...ids]) })
    // The first click only shows what the no will do.
    await choices.press('discard')
    assert.deepEqual(calls, [{ name: 'save', args: null }, { name: 'review.preview', args: { id, verdict: 'discard', summary: '', head: SHOWN } }])
    assert.equal(choices.armed(), 'discard')
    // The second does it, with the token the host answered.
    await choices.press('discard')
    assert.deepEqual(calls.at(-1), { name: 'review.verdict', args: { id, verdict: 'discard', summary: '', confirm: TOKEN.discard, head: SHOWN } })
    assert.equal(choices.getState().message, 'Done: discard')
    // A no posts no review, so the comments written on it are not marked as sent.
    assert.equal(sendsComments(id, 'discard'), false)
    assert.deepEqual(sent, [])
  }
})

test('Remove and delete branch is the last choice for both kinds, with no key of its own, shown before it goes, and takes no comments with it', async () => {
  for (const [id, kind] of [[CHANGE, 'change'], [PULL, 'pull']] as const) {
    const last = VERDICT_CHOICES[kind].at(-1)!
    assert.deepEqual([last.verdict, last.label, last.keys], ['discard-branch', 'Remove and delete branch', undefined], `${kind}: it is last and no single key gives it`)

    const { choices, calls } = panel(id, host, { comments: () => ['n1'] })
    await choices.press('discard-branch')
    assert.deepEqual(calls, [{ name: 'save', args: null }, { name: 'review.preview', args: { id, verdict: 'discard-branch', summary: '', head: SHOWN } }], 'the first click only shows what it deletes')
    await choices.press('discard-branch')
    assert.deepEqual(calls.at(-1), { name: 'review.verdict', args: { id, verdict: 'discard-branch', summary: '', confirm: TOKEN['discard-branch'], head: SHOWN } })
    assert.equal(sendsComments(id, 'discard-branch'), false)
  }
})

test('an agent verdict notification applies only to the matching live review at the reviewed commit', () => {
  const action = { type: 'review-action' as const, id: 'change:x:1', head: 'a'.repeat(40), verdict: 'approve-merge' as const, message: 'Queued' }
  const review = { id: action.id, change: { head: action.head } }
  assert.equal(matchesAgentAction(action, review, true), true)
  assert.equal(matchesAgentAction(action, review, false), false)
  assert.equal(matchesAgentAction(action, { ...review, id: 'change:x:2' }, true), false)
  assert.equal(matchesAgentAction(action, { ...review, change: { head: 'b'.repeat(40) } }, true), false)
})
