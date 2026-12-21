import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { checkArguments } from '#shared/commands/registry.ts'
import { targetOfReviewId } from '#shared/review/ids.ts'
import { foldNotes, type Note } from '#shared/review/notes.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import type { PullReviewPost, Verdict } from '#shared/review/verdict.ts'
import { reviewSuggestions } from '../../packages/change-review/src/suggestions.ts'
import { assessmentFolder, Assessments } from '../src/review/assessment.ts'
import { Reviews } from '../src/review/reviews.ts'
import { reviewHandlers } from '../src/review/seat.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

const sample = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const files = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8')) as ReviewFileContents[]
const path = 'src/cli/runtime.mjs'
const { base, head } = sample.change
const lines = files.find(file => file.path === path)!.head!.split('\n')
const drafts = reviewSuggestions({ base, head }, [{
  path,
  // The last candidate has a valid content identity, but line 11 is unchanged in the actual review.
  hunks: [177, 10, 11].map(line => ({ oldStart: line - 1, oldLines: 0, newStart: line, newLines: 1, lines: ['+' + lines[line - 1]] })),
}], JSON.stringify({ suggestions: [
  { line: 177, level: 'high', impact: 'A late event overwrites the action shown for a new turn.', fix: 'Match the event to its turn first.' },
  { line: 10, level: 'mid', impact: 'A missing helper stops startup before a warning can be shown.', fix: 'Ship the helper with the runtime.' },
  { line: 11, level: 'mid', impact: 'The old handler drops all events while the worker is busy.', fix: 'Buffer one event while the queue drains.' },
].map(row => ({ ...row, path, side: 'added', quote: lines[row.line - 1], origin: 'introduced' })) }), [])
const [high, mid, wrong] = drafts
const authored = (id: string, text: string): Note => ({ id, step: sample.story[0]!.id, target: { kind: 'step' }, intent: 'comment', author: 'user', at: 101, text })

async function fixture(t: TestContext, local = false) {
  assert.equal(drafts.length, 3)
  const root = temporaryDirectory(t)
  const id = local ? 'change:shop:a12345' : 'pr:acme/shop/482'
  const target = targetOfReviewId(id)!
  const store = reviewStore(root)
  store.write(target, { ...sample, id }, files, { preparedAt: new Date(1000).toISOString(), storyBy: 'host', owner: { mine: true, author: 'dev' } })
  const folder = assessmentFolder(root, target, head)
  mkdirSync(folder, { recursive: true })
  const graph = { schema: 'review-graph/1', base, head, nodes: [], edges: [], test_evidence_version: 1, coverage: { truncated: false, notes: [] } }
  const replace = (suggestions = drafts) => writeFileSync(join(folder, 'graph.json'), JSON.stringify({ ...graph, suggestions }))
  replace()
  writeFileSync(join(folder, 'story.md'), 'Review of the runtime.')
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({ range: { base, head }, at: new Date(1000).toISOString(), level: 'mid', safe: 1, worthALook: 1, needsYou: 1, critical: false, storyBy: 'host' }))
  const live = { base, head, diffReads: 0, allow: true, author: 'other', duringComparison: () => {}, duringPost: () => {} }
  const source = {
    head: async () => live.head, start: async () => { live.duringComparison(); return live.base },
    read: async (): Promise<never> => { throw new Error('already prepared') },
  }
  const posts: PullReviewPost[] = []
  const work: unknown[][] = []
  const open = async () => {
    const reviews = new Reviews({
      store: reviewStore(root),
      assessments: new Assessments({ root, repoOf: () => null, run: async () => { throw Error('no model') } }),
      sources: { change: source, pull: source },
      now: () => 12345,
      card: () => local ? { landing: 'merge', yes: 'Merge', branch: sample.change.branch, pr: null } : null,
      gh: async (args, input) => {
        const done = (value: unknown) => ({ kind: 'done' as const, stdout: JSON.stringify(value) })
        if (args.some(arg => arg.includes('/files?'))) {
          live.diffReads++
          return done([{ filename: path, patch: '@@ -176,0 +177,1 @@\n+' + lines[176] }])
        }
        if (args.at(-1) === 'user') return done({ login: 'dev' })
        if (args[1] === 'view') return { kind: 'missing' }
        if (args.includes('PUT')) return done({ merged: false, message: 'merge blocked' })
        if (!args.includes('--method')) return done({ state: 'open', user: { login: live.author }, head: { sha: live.head }, base: { ref: 'main' } })
        if (!live.allow) throw Error('host refused')
        posts.push(JSON.parse(input!) as PullReviewPost)
        live.duringPost()
        return done({ html_url: 'https://example.invalid/review' })
      },
      work: () => ({ workAction: async (...args) => {
        if (!live.allow) return { ok: false, message: 'Work refused' }
        work.push(args)
        return { ok: true, message: 'Sent to Work.' }
      } }),
    })
    t.after(() => reviews.close())
    await reviews.lookAgain(id)
    return reviews
  }
  const reviews = await open()
  const commands = reviewHandlers(reviews)
  const request = (suggestionIds: string[] | undefined, verdict: Verdict = local ? 'request-changes' : 'comment') => ({
    id, verdict, head, summary: '', ...(suggestionIds ? { suggestionIds } : {}),
  })
  const preview = async (ids?: string[], verdict?: Verdict) => commands['review.preview']!(request(ids, verdict))
  const confirm = async (confirm: string, ids?: string[], verdict?: Verdict) => commands['review.verdict']!({ ...request(ids, verdict), confirm })
  const write = (...notes: Note[]) => reviews.saveNotes(id, { entries: notes.map(note => ({ op: 'put', note })), draft: null })
  const read = () => foldNotes(store.notes(target).entries)
  return { reviews, open, id, live, posts, work, request, preview, confirm, write, read, replace }
}

test('preview and verdict accept only unique, bounded suggestion IDs, never replacement text', async t => {
  const { request } = await fixture(t)
  for (const command of ['review.preview', 'review.verdict'] as const) {
    const check = (ids: unknown) => checkArguments(command, { ...request(undefined), suggestionIds: ids, ...(command === 'review.verdict' ? { confirm: 'b'.repeat(64) } : {}) }).ok
    assert.equal(check([high!.id, mid!.id]), true)
    for (const bad of [[high], ['bad'], [high!.id, high!.id], Array.from({length: 9}, (_, i) => String(i).repeat(24))]) assert.equal(check(bad), false)
  }
})

test('only changed lines are offered; the PR gets just the checked comments with the previewed anchors', async t => {
  const { reviews, open, id, live, posts, preview, confirm, read } = await fixture(t)
  assert.deepEqual(reviews.get(id).assessment?.suggestions, [high!, mid!])
  await assert.rejects(preview(), /nothing to post/)
  await assert.rejects(preview([wrong!.id]), /suggestion/i)
  const one = [high!.id]
  const shown = await preview(one)
  assert.deepEqual(shown.post, { commit_id: head, event: 'COMMENT', comments: [{ path, line: 177, side: 'RIGHT', body: high!.text }] })
  await assert.rejects(confirm(shown.confirm, [mid!.id]), /changed/)
  assert.deepEqual(posts, [])
  await Promise.all([
    confirm(shown.confirm, one), confirm(shown.confirm, one),
    assert.rejects(confirm(shown.confirm, [mid!.id]), /another verdict/i),
  ])
  assert.deepEqual(posts, [shown.post])
  assert.equal(live.diffReads, 1, 'one PR diff per comparison, not one per selection or press')
  assert.deepEqual(read(), [], 'suggestions never become authored notes')
  const reopened = await open()
  assert.deepEqual(reopened.get(id).assessment?.suggestions, [mid!])
  await assert.rejects(preview(one), /suggestion/i)
  const noted = reviews.status(id).notesAt
  assert.ok(noted, 'a suggestions-only delivery wakes other views')
  const rest = await preview([mid!.id], 'request-changes')
  assert.match(rest.post!.body!, /src\/cli\/runtime.mjs.*10.*missing helper/i, 'a hidden line is named in the review body, never relocated')
  assert.deepEqual(rest.post!.comments, [])
  await confirm(rest.confirm, [mid!.id], 'request-changes')
  assert.ok(reviews.status(id).notesAt! > noted, 'two deliveries in one millisecond both refresh the open review')
})

test('Work feedback and the sent receipt preserve the unselected drafts and user questions', async t => {
  const { reviews, id, work, write, read, preview, confirm, live } = await fixture(t, true)
  const ask = { ...authored('q', 'Why this branch?'), intent: 'question' as const }
  const note = authored('n', 'Please keep the previous label.')
  write(note, ask)
  const ids = [mid!.id]
  await assert.rejects(preview(ids, 'approve-merge'), /suggestion/i)
  const shown = await preview(ids)
  assert.ok(shown.note!.includes(head), 'the Work agent gets the reviewed commit, not just a path')
  assert.match(shown.note!, /previous label/)
  assert.match(shown.note!, /src\/cli\/runtime.mjs.*10/)
  assert.ok(shown.note!.includes(mid!.text))
  assert.ok(!shown.note!.includes(high!.text))
  assert.match(shown.note!, /Why this branch/)
  assert.notEqual((await preview()).confirm, shown.confirm)
  live.allow = false
  await assert.rejects(confirm(shown.confirm, ids), /Work refused/)
  assert.deepEqual(read(), [note, ask])
  assert.deepEqual(reviews.get(id).assessment?.suggestions, [high!, mid!])
  live.allow = true
  await confirm(shown.confirm, ids)
  assert.deepEqual(work, [['ask', 'shop', 'a12345', shown.note]])
  write(note, ask)
  assert.deepEqual(read(), [{ ...note, sent: 12345 }, { ...ask, sent: 12345 }])
  assert.deepEqual(reviews.get(id).assessment?.suggestions, [high!])
})

test('a host receipt cannot mark a new user note as sent; a stale save cannot undo a suggestion receipt', async t => {
  const { id, reviews, posts, write, read, live, preview, confirm } = await fixture(t)
  const note = authored('first', 'Please remove the extra log.')
  const later = authored('later', 'Keep the second log.')
  write(note)
  const ids = [high!.id, mid!.id]
  const shown = await preview(ids)
  assert.match(shown.post!.body!, /extra log/)
  assert.match(shown.post!.body!, /missing helper/)
  live.duringPost = () => write(later)
  live.allow = false
  await assert.rejects(confirm(shown.confirm, ids), /host refused/)
  assert.deepEqual(read(), [note])
  live.allow = true
  await confirm(shown.confirm, ids)
  assert.deepEqual(posts, [shown.post])
  write(note)
  assert.deepEqual(read(), [{ ...note, sent: 12345 }, later])
  assert.deepEqual(reviews.get(id).assessment?.suggestions ?? [], [])
  const other = await preview()
  assert.ok(JSON.stringify(other.post).includes(later.text))
  assert.ok(!JSON.stringify(other.post).includes(note.text))
})

test('approval includes the selected change comments; a later failed merge does not undo their delivery', async t => {
  const { live, posts, preview, confirm, open, id, reviews } = await fixture(t)
  const ids = [high!.id]
  const approval = await preview(ids, 'approve')
  assert.equal(approval.post!.event, 'APPROVE')
  assert.deepEqual(approval.post!.comments.map(c => c.body), [high!.text])
  live.author = 'dev'
  const shown = await preview(ids, 'approve-merge')
  assert.equal(shown.post!.event, 'COMMENT')
  await assert.rejects(confirm(shown.confirm, ids, 'approve-merge'), /merge blocked/)
  assert.deepEqual(posts, [shown.post])
  assert.ok(reviews.status(id).notesAt, 'the posted review still refreshes even if merging failed')
  const reopened = await open()
  assert.deepEqual(reopened.get(id).assessment?.suggestions, [mid!])
  await assert.rejects(confirm(shown.confirm, ids, 'approve-merge'), /suggestion/i)
  assert.equal(posts.length, 1)
})

test('a replacement assessment racing the final comparison check cannot send a withdrawn draft', async t => {
  for (const local of [true, false]) {
    const { live, preview, confirm, replace, posts, work } = await fixture(t, local)
    const ids = [high!.id]
    const shown = await preview(ids)
    live.duringComparison = () => replace([mid!])
    await assert.rejects(confirm(shown.confirm, ids), /suggested comments changed/i)
    assert.deepEqual([posts, work], [[], []])
  }
})

test('a changed assessment, comparison base or live head cancels confirmation on either route', async t => {
  for (const local of [true, false]) {
    const { posts, work, preview, confirm, replace, live } = await fixture(t, local)
    const ids = [high!.id]
    const shown = await preview(ids)
    replace([mid!])
    await assert.rejects(confirm(shown.confirm, ids), /suggestion/i)
    replace()
    live.base = 'f'.repeat(40)
    await assert.rejects(confirm(shown.confirm, ids), /comparison|review/i)
    live.base = base
    live.head = 'a'.repeat(40)
    await assert.rejects(confirm(shown.confirm, ids), /moved|review/i)
    assert.deepEqual([posts, work], [[], []])
  }
})
