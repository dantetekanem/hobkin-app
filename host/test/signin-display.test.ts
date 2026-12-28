import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelsState } from '#shared/protocol/models.ts'
import type { ModelAccess } from '../src/model-access.ts'
import { SignIn } from '../src/signin.ts'
import type { PiAuthInteraction } from '../src/pi.ts'

const catalog: ModelsState = {
  providers: [{ id: 'fake', name: 'Fake', connected: false, signIn: { label: 'Fake', subscription: false } }],
  models: [],
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test('an older catalog failure leaves the newer sign-in display visible', async () => {
  let rejectList!: (error: Error) => void
  const staleList = new Promise<ModelsState>((_, reject) => { rejectList = reject })
  let lists = 0
  let current: PiAuthInteraction | undefined
  let logins = 0
  let finishSecond!: () => void
  const second = new Promise<void>((resolve) => { finishSecond = resolve })
  const access: ModelAccess = {
    list: () => ++lists === 2 ? staleList : Promise.resolve(catalog),
    update: async () => { throw Error('Unexpected update') },
    login: async (_provider, interaction) => {
      if (++logins === 1) return
      current = interaction
      interaction.notify({ type: 'progress', message: 'Waiting for approval' })
      const close = new AbortController()
      const prompt = interaction.prompt({ type: 'manual_code', message: 'Fake prompt', signal: close.signal })
      try { await second } finally { close.abort(); await prompt.catch(() => {}) }
    },
    logout: async () => {},
    hasStoredCredential: async () => false,
    storeKeyCommand: async () => {},
  }
  const signIn = new SignIn({ access: async () => access, openUrl: () => {}, log: () => {}, onChange: () => {}, keychain: false })
  await signIn.refresh()
  await signIn.start('fake')
  await settle()
  try {
    assert.equal(lists, 2)
    assert.deepEqual(signIn.state, { status: 'signing-in', provider: 'fake', finishing: true, lines: ['Refreshing model access…'] })
    await assert.rejects(signIn.start('fake'), /already under way/)
    assert.equal(logins, 1)
    rejectList(Error('Old catalog failed'))
    await settle()
    // Pi did sign in, so what failed is the read after it: the user is told to check again, not to sign in twice.
    assert.deepEqual(signIn.state, { status: 'signed-out', problem: { code: 'catalog', provider: 'fake', message: 'Pi signed in, but I could not confirm model access. Check again to refresh without signing in twice.' } })

    await signIn.start('fake')
    await settle()
    assert.equal(signIn.state.status, 'signing-in')
    if (signIn.state.status !== 'signing-in') throw Error('Missing sign-in display')
    const prompt = signIn.state.prompt
    assert.equal(prompt?.message, 'Fake prompt')
    assert.ok(current)
    current.notify({ type: 'progress', message: 'Still waiting' })
    assert.deepEqual(signIn.state, { status: 'signing-in', provider: 'fake', prompt, lines: ['Waiting for approval', 'Still waiting'] })
  } finally {
    rejectList(Error('Test cleanup'))
    finishSecond()
    await settle()
  }
})
