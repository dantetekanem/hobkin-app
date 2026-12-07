import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { Unavailable } from '../src/commands.ts'
import type { HostContext, HostPart } from '../src/integration-contract.ts'
import { IntegrationHost, type IntegrationHostOptions, type IntegrationModule } from '../src/integration-host.ts'

/** A folder's code made in the test, named `id`, with no commands or screens. */
const inline = (id: string, part: HostPart | ((context: HostContext) => HostPart), name = id): IntegrationModule => ({
  folder: id,
  manifest: defineIntegration({ id, name, line: 'x', screens: [], commands: {} }),
  host: (context) => (typeof part === 'function' ? part(context) : part),
})

async function loaded(t: TestContext, modules: IntegrationModule[], more: Partial<IntegrationHostOptions> = {}) {
  const logs: string[] = []
  const host = await IntegrationHost.load({
    integrations: modules,
    live: false,
    log: (line) => logs.push(line),
    changed: () => {},
    connected: () => true,
    hobkin: () => {
      throw new Unavailable('hobkin is not open')
    },
    dataRoot: () => '/nowhere',
    snapshotWork: () => undefined,
    ...more,
  })
  t.after(() => host.close())
  return { host, logs }
}

const WAV = Buffer.from('RIFF....WAVE').toString('base64')

test('with no part that changes replies there is no version, so no window asks, and a reply comes back as written', async (t) => {
  const { host } = await loaded(t, [inline('plain-one', {})])
  assert.equal(host.repliesVersion(), null)
  assert.deepEqual(await host.dress({ text: 'All tests pass.', surface: 'main', role: 'assistant' }), { glosses: [] })
})

test('the version joins each part that changes replies, and changes when a part says so', async (t) => {
  let percent = 10
  const { host } = await loaded(t, [
    inline('gloss-a', { replies: { version: () => `p${percent}`, dress: () => [] } }),
    inline('gloss-b', { replies: { version: () => 'v1', dress: () => [] } }),
  ])
  assert.equal(host.repliesVersion(), 'gloss-a:p10 gloss-b:v1')
  percent = 20
  assert.equal(host.repliesVersion(), 'gloss-a:p20 gloss-b:v1')
})

test('glosses come cleaned, named for their integration, in folder order, and a later part never glosses the same words', async (t) => {
  const seen: unknown[] = []
  const { host } = await loaded(t, [
    inline('gloss-a', {
      replies: {
        version: () => '1',
        dress: (reply) => {
          seen.push(reply)
          return [
            { text: ' the tests pass ', shown: 'les tests passent', lang: 'fr-CA' },
            { text: 'deploy', shown: 'déployer', note: 'to deploy', say: false, lang: 'not a tag!' },
            { text: 'same', shown: 'same' },
            { text: 'two\nlines', shown: 'deux lignes' },
            { shown: 'no words' },
          ] as never
        },
        say: () => ({ audio: WAV }),
      },
    }, 'Francês'),
    inline('gloss-b', { replies: { version: () => '1', dress: () => [{ text: 'the tests pass', shown: 'os testes passam' }, { text: 'merge', shown: 'fusionner' }] } }),
  ])
  const { glosses } = await host.dress({ text: 'Now the tests pass. Deploy, then merge.', surface: 'durable', role: 'assistant' })
  assert.deepEqual(seen, [{ text: 'Now the tests pass. Deploy, then merge.', surface: 'durable', role: 'assistant' }])
  assert.deepEqual(glosses, [
    { text: 'the tests pass', shown: 'les tests passent', note: 'the tests pass', lang: 'fr-CA', by: 'gloss-a', from: 'Francês', say: true, kind: 'gloss' },
    { text: 'deploy', shown: 'déployer', note: 'to deploy', lang: null, by: 'gloss-a', from: 'Francês', say: false, kind: 'gloss' },
    { text: 'merge', shown: 'fusionner', note: 'merge', lang: null, by: 'gloss-b', from: 'gloss-b', say: false, kind: 'gloss' },
  ])
})

test('a part that fails or is too slow leaves the reply as written, and the others still gloss it', async (t) => {
  const { host, logs } = await loaded(t, [
    inline('gloss-a', { replies: { version: () => '1', dress: () => { throw Error('the model is away') } } }),
    inline('gloss-b', { replies: { version: () => '1', dress: () => [{ text: 'merge', shown: 'fusionner' }] } }),
  ])
  const { glosses } = await host.dress({ text: 'Then merge.', surface: 'main', role: 'assistant' })
  assert.deepEqual(glosses.map(({ shown }) => shown), ['fusionner'])
  assert.ok(logs.some((line) => line.startsWith('gloss-a: It could not change a reply: the model is away')), logs.join('\n'))
})

test("say asks the part that gave the gloss, and answers its audio or refuses with that part's reason", async (t) => {
  const asked: unknown[] = []
  const { host } = await loaded(t, [
    inline('gloss-a', { replies: { version: () => '1', dress: () => [], say: (words) => { asked.push(words); return { audio: WAV, type: 'audio/wav' } } } }),
    inline('gloss-b', { replies: { version: () => '1', dress: () => [], say: () => { throw Error('No French voice is installed.') } } }),
    inline('gloss-c', { replies: { version: () => '1', dress: () => [], say: () => ({ audio: 'not base64 at all!' }) } }),
    inline('gloss-d', { replies: { version: () => '1', dress: () => [] } }),
  ])
  assert.deepEqual(await host.say('gloss-a', 'les tests passent', 'fr-CA'), { audio: WAV, type: 'audio/wav' })
  assert.deepEqual(asked, [{ text: 'les tests passent', lang: 'fr-CA' }])
  await assert.rejects(host.say('gloss-b', 'bonjour', null), (error: Error) => error instanceof Unavailable && error.message === 'No French voice is installed.')
  await assert.rejects(host.say('gloss-c', 'bonjour', null), /gave no audio/)
  await assert.rejects(host.say('gloss-d', 'bonjour', null), /does not speak/)
  await assert.rejects(host.say('nobody', 'bonjour', null), /does not speak/)
})

test('a part whose replies hooks are not functions is left out whole, with why', async (t) => {
  const { host, logs } = await loaded(t, [inline('gloss-bad', { replies: { version: '1', dress: () => [] } as never })])
  assert.deepEqual(host.ids(), [])
  assert.ok(logs.some((line) => line.includes('The integration gloss-bad is left out: its replies hooks need version and dress')), logs.join('\n'))
})

test('a part asks the Fast tier through the host, within its limits, and gets no ask on a host without models', async (t) => {
  const questions: { system: string; prompt: string; aborted: boolean }[] = []
  let context!: HostContext
  const capture = inline('asker', (given) => {
    context = given
    return {}
  })
  await loaded(t, [capture], { ask: async ({ system, prompt, signal }) => (questions.push({ system, prompt, aborted: signal.aborted }), 'Bonjour') })
  assert.equal(await context.ask!({ system: 'Translate.', prompt: 'Hello' }), 'Bonjour')
  assert.deepEqual(questions, [{ system: 'Translate.', prompt: 'Hello', aborted: false }])
  await assert.rejects(context.ask!({ system: '', prompt: '   ' }), /needs a prompt/)
  await assert.rejects(context.ask!({ system: '', prompt: 'x'.repeat(200_001) }), /at most 200000 characters/)

  let bare!: HostContext
  await loaded(t, [inline('asker-two', (given) => { bare = given; return {} })])
  assert.equal('ask' in bare, false)
})

test("the user's own message reaches the parts as theirs, and a part may answer fixes, which keep their kind", async (t) => {
  const seen: unknown[] = []
  const { host } = await loaded(t, [
    inline('fixer', {
      replies: {
        version: () => '1',
        dress: (reply) => {
          seen.push(reply)
          return reply.role === 'user'
            ? [{ text: 'tu fait', shown: 'tu fasses', note: 'Subjonctif après « vouloir que ».', lang: 'fr-CA', kind: 'fix' }, { text: 'demain', shown: 'tomorrow', kind: 'nonsense' as never }, { text: 'Je veux', shown: 'Je voudrais', kind: 'fix' }]
            : []
        },
      },
    }),
  ])
  const { glosses } = await host.dress({ text: 'Je veux que tu fait le deploy demain.', surface: 'main', role: 'user' })
  assert.deepEqual(seen, [{ text: 'Je veux que tu fait le deploy demain.', surface: 'main', role: 'user' }])
  assert.deepEqual(glosses.map(({ text, shown, note, kind }) => ({ text, shown, note, kind })), [
    { text: 'tu fait', shown: 'tu fasses', note: 'Subjonctif après « vouloir que ».', kind: 'fix' },
    { text: 'demain', shown: 'tomorrow', note: 'demain', kind: 'gloss' },
    { text: 'Je veux', shown: 'Je voudrais', note: '', kind: 'fix' },
  ])
})
