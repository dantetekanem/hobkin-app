import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { peopleFinder, pullPeople } from '../src/review/people.ts'
import { temporaryDirectory } from './support.ts'

const LOOKUP = { command: ['corp-people', '--email', '{email}'], profile: 'https://people.example.invalid/u/{id}' }
const DAY = 24 * 60 * 60_000

/** A lookup that answers from a table, writing down every email it was asked for. */
function finder(t: Parameters<typeof temporaryDirectory>[0], table: Record<string, unknown>, { fails = false, lookup = LOOKUP as typeof LOOKUP | null } = {}) {
  const asked: string[] = []
  let clock = Date.parse('2026-11-19T12:00:00Z')
  const run = async (_file: string, args: readonly string[]) => {
    const email = args.at(-1)!
    asked.push(email)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const out = Buffer.from(email in table ? JSON.stringify(table[email]) : 'null')
    return fails ? { started: false as const, reason: 'corp-people is not installed' } : { started: true as const, code: 0, signal: null, timedOut: false, aborted: false, overflow: false, stdout: out, stderr: Buffer.from(''), tail: '', seconds: 0 }
  }
  const file = join(temporaryDirectory(t), 'people.json')
  const find = peopleFinder({ file: () => file, lookup: () => lookup ?? undefined, run, now: () => clock })
  return { find, asked, later: (ms: number) => (clock += ms) }
}

test('a person is looked up by email once and kept; two asks at once make one lookup; someone not found is asked again the next day', async (t) => {
  const { find, asked, later } = finder(t, { 'ana@example.invalid': { id: 'ana.souza', name: 'Ana Souza' } })
  const [first, second] = await Promise.all([find('Ana@Example.invalid'), find('ana@example.invalid')])
  assert.deepEqual(first, { name: 'Ana Souza', url: 'https://people.example.invalid/u/ana.souza' })
  assert.deepEqual(second, first)
  assert.deepEqual(await find('ana@example.invalid'), first)
  assert.deepEqual(asked, ['ana@example.invalid'], 'one lookup')

  assert.equal(await find('bo@example.invalid'), null)
  assert.equal(await find('bo@example.invalid'), null)
  assert.equal(asked.length, 2, 'not found is kept for a day')
  later(DAY + 1)
  await find('bo@example.invalid')
  assert.equal(asked.length, 3)
})

test('a lookup that cannot run keeps nothing; none is made without a finder or for a malformed email; an id that is not plain gives no link', async (t) => {
  const failing = finder(t, {}, { fails: true })
  assert.equal(await failing.find('ana@example.invalid'), null)
  await failing.find('ana@example.invalid')
  assert.equal(failing.asked.length, 2, 'asked again, since nothing was kept')

  const none = finder(t, {}, { lookup: null })
  assert.equal(await none.find('ana@example.invalid'), null)
  const plain = finder(t, { 'odd@example.invalid': { id: 'a/../b', name: 'Odd' } })
  assert.equal(await plain.find('not an email'), null)
  assert.equal(await plain.find('--help@example.invalid'), null)
  assert.equal(await plain.find('-o@example.invalid'), null)
  assert.deepEqual([none.asked, plain.asked], [[], []])
  assert.deepEqual(await plain.find('odd@example.invalid'), { name: 'Odd' })
})

test('who a pull request is from: its author, or the agent that opened it and the first person its requested-by line names, never one after modified by', async () => {
  const known: Record<string, { name: string; url?: string }> = { 'ana@example.invalid': { name: 'Ana Souza', url: 'https://people.example.invalid/u/ana' } }
  const find = async (email: string) => known[email] ?? null
  const agents = [{ host: 'github', login: 'helper-bot[bot]', name: 'Helper' }, { host: 'corp', login: 'corp-bot', name: 'Corp Helper' }]
  const github = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 1 }
  const corp = { ...github, host: 'corp' }
  assert.deepEqual(await pullPeople({ target: github, author: 'dev', description: '', agents, find }), { author: { name: 'dev', url: 'https://github.com/dev' } })
  assert.deepEqual(await pullPeople({ target: github, author: 'renovate[bot]', description: '', agents, find }), { author: { name: 'renovate[bot]', url: 'https://github.com/apps/renovate' } })
  assert.deepEqual(await pullPeople({ target: github, author: 'helper-bot[bot]', description: 'Requested by: Ana <ana@example.invalid>, modified by bo@example.invalid', agents, find }), {
    author: { name: 'Helper', url: 'https://github.com/apps/helper-bot' },
    for: { name: 'Ana Souza', url: 'https://people.example.invalid/u/ana' },
  })
  assert.deepEqual(await pullPeople({ target: corp, author: 'ana@example.invalid', description: '', agents, find }), { author: { name: 'Ana Souza', url: 'https://people.example.invalid/u/ana' } })
  assert.deepEqual(await pullPeople({ target: corp, author: 'corp-bot', description: 'Requested by someone else, modified by ana@example.invalid', agents, find }), { author: { name: 'Corp Helper' } }, 'no link off GitHub, and nobody after modified by')
  assert.deepEqual(await pullPeople({ target: corp, author: 'cy@example.invalid', description: '', agents, find }), { author: { name: 'cy@example.invalid' } }, 'one who cannot be looked up shows as they are')
  assert.deepEqual(await pullPeople({ target: corp, author: null, description: '', agents, find }), { author: null })
})

test("a review's people come from the author it kept, else from its pull request's host; a finished change Hobkin has no card of names nobody", async (t) => {
  const { readFileSync } = await import('node:fs')
  const { Reviews } = await import('../src/review/reviews.ts')
  const { reviewStore } = await import('../src/review/store.ts')
  const { pullSource } = await import('../src/review/sources.ts')
  const sample = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8'))
  const files = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8'))
  const store = reviewStore(temporaryDirectory(t))
  const kept = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 1 }
  const older = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 2 }
  store.write(kept, { ...sample, change: { ...sample.change, description: 'Requested by ana@example.invalid' } }, files, { preparedAt: '2026-11-19T12:00:00.000Z', storyBy: 'host', owner: { author: 'helper-bot[bot]', mine: false } })
  store.write(older, sample, files)
  const asked: unknown[] = []
  const gh = async (args: readonly string[]) => (args.includes('repos/acme/shop/pulls/2') ? { kind: 'done' as const, stdout: JSON.stringify({ user: { login: 'dev' }, body: '' }) } : { kind: 'failed' as const, code: 1, stdout: '', stderr: 'HTTP 404' })
  const reviews = new Reviews({
    store,
    sources: { change: pullSource({ gh }), pull: pullSource({ gh }) },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
    gh,
    peopleOf: async (_target, facts) => (asked.push(facts), { author: facts.author ? { name: facts.author } : null }),
  })
  t.after(() => reviews.close())
  assert.deepEqual(await reviews.people('pr:acme/shop/1'), { author: { name: 'helper-bot[bot]' } })
  assert.deepEqual(await reviews.people('pr:acme/shop/2'), { author: { name: 'dev' } })
  assert.deepEqual(asked, [{ author: 'helper-bot[bot]', description: 'Requested by ana@example.invalid' }, { author: 'dev', description: '' }])
  assert.equal(await reviews.people('change:hobkin:7d02c9'), null)
})

test("a finished change's people are its pull request's, asked of its host once; a change with no pull request names nobody", async (t) => {
  const { Reviews } = await import('../src/review/reviews.ts')
  const { reviewStore } = await import('../src/review/store.ts')
  const { pullSource } = await import('../src/review/sources.ts')
  const asked: string[] = []
  const openedPull = { user: { login: 'helper-bot[bot]' }, body: 'Requested by ana@example.invalid\r\n' }
  const gh = async (args: readonly string[]) => {
    asked.push(args.find((word) => word.startsWith('repos/')) ?? args.join(' '))
    if (args.includes('repos/acme/shop/pulls/482')) return { kind: 'done' as const, stdout: JSON.stringify(openedPull) }
    return { kind: 'failed' as const, code: 1, stdout: '', stderr: 'HTTP 404' }
  }
  const facts: unknown[] = []
  const reviews = new Reviews({
    store: reviewStore(temporaryDirectory(t)),
    sources: { change: pullSource({ gh }), pull: pullSource({ gh }) },
    work: () => ({ workAction: async () => ({}) }),
    card: (_slug, item) => ({ landing: 'mergePr', yes: 'Merge it', branch: null, pr: item === 'opened' ? 'https://github.com/Acme/Shop/pull/482' : null }),
    gh,
    peopleOf: async (target, said) => (facts.push({ target, ...said }), { author: said.author ? { name: said.author } : null }),
  })
  t.after(() => reviews.close())

  const first = await reviews.people('change:hobkin:opened')
  const again = await reviews.people('change:hobkin:opened')

  assert.deepEqual(first, { author: { name: 'helper-bot[bot]' } })
  assert.deepEqual(again, first)
  assert.deepEqual(facts[0], { target: { kind: 'pull', owner: 'acme', repo: 'shop', number: 482 }, author: 'helper-bot[bot]', description: 'Requested by ana@example.invalid' })
  assert.deepEqual(asked, ['repos/acme/shop/pulls/482'], 'the code host is asked once for the pull request')

  const local = await reviews.people('change:hobkin:local')

  assert.equal(local, null)
  assert.deepEqual(asked, ['repos/acme/shop/pulls/482'], 'and never for a change that opened none')
})
