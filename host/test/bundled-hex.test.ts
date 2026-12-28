import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { COMMANDS } from '../../shared/commands/registry.ts'
import { hexEnvironment, hexFiles, hexLocations, type HexCatalog } from '../src/voice/hex.ts'
import { HexSetup, installHex, packagedHex, type HexInstallOptions } from '../src/voice/install-hex.ts'

const pin = (body: string) => ({ size: body.length, sha256: createHash('sha256').update(body).digest('hex') })
const catalog: HexCatalog = {
  binary: pin('command'),
  archive: { ...pin('archive'), url: 'archive' },
  weights: ['speech', 'vad'].map(name => ({ name: name + '.gguf', ...pin(name), url: name })),
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'hex-install-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const locations = hexLocations(root, join(root, 'System'))
  const requested: string[] = []
  const save = (file: string, text: string) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  const app = (folder: string) => {
    const exe = join(folder, 'Hex.app/Contents/MacOS/hex')
    save(exe, 'command')
    chmodSync(exe, 0o755)
    return exe
  }
  const options: HexInstallOptions = {
    locations, catalog,
    get: async url => { requested.push(url); return new Response(url) },
    unpack: async (zip, into) => {
      assert.equal(readFileSync(zip, 'utf8'), 'archive')
      app(into)
    },
  }
  return { root, locations, options, requested, save, app }
}

const install = (options: HexInstallOptions) => installHex(new AbortController().signal, options)

test('only a real, live packaged Apple silicon Mac provisions Hex; no agent can trigger the retry', () => {
  const release = { repo: '/Applications/hobkin.app/Contents/Resources/app', live: true, real: true, dev: false, platform: 'darwin', arch: 'arm64' }
  assert.ok(packagedHex(release))
  for (const change of [{ live: false }, { real: false }, { dev: true }, { repo: '/checkout' }, { repo: '/stage/app' }, { arch: 'x64' }, { platform: 'linux' }]) {
    assert.equal(packagedHex({ ...release, ...change }), false)
  }
  assert.equal(COMMANDS['setup.install-hex'].outside, true)
  assert.equal('hobkin' in COMMANDS['setup.install-hex'], false)
})

test('a clean Mac gets Hex once, then runs from verified files without any download or profile access', async t => {
  const { root, locations, options, requested } = fixture(t)
  assert.equal(await hexFiles(locations, catalog), null)
  await install(options)
  await install(options)
  assert.deepEqual(requested, ['archive', 'speech', 'vad'])
  const files = await hexFiles(locations, catalog)
  assert.ok(files)
  assert.equal(readFileSync(files.command, 'utf8'), 'command')
  const scratch = join(root, 'clip')
  const env = await hexEnvironment(files, scratch)
  assert.equal(env.HEX_APPLICATION_SUPPORT_DIR, scratch)
  assert.equal(env.HOME, scratch)
  assert.equal(env.OPENAI_API_KEY, undefined)
  const link = join(scratch, 'models/speech.gguf')
  const source = realpathSync(link)
  const receipt = readFileSync(link + '.verified.json', 'utf8')
  assert.equal(JSON.parse(receipt).sha256, pin('speech').sha256)
  assert.ok(receipt.includes(statSync(source, { bigint: true }).mtimeNs.toString()))
  rmSync(scratch, { recursive: true })
  assert.equal(readFileSync(source, 'utf8'), 'speech')
  writeFileSync(source, 'broken')
  assert.equal(await hexFiles(locations, catalog), null, 'same-size tampering invalidates the verification cache')
  await install(options)
  assert.deepEqual(requested, ['archive', 'speech', 'vad', 'speech'])
})

test('reuse a verified app and individual models, without switching, repairing or writing into the user profile', async t => {
  const { root, options, locations, requested, app, save } = fixture(t)
  const exe = app(join(root, 'System'))
  const support = join(root, 'Library/Application Support/hex')
  save(join(support, 'config.json'), 'unrelated model')
  save(join(support, 'models/speech.gguf'), 'speech')
  save(join(support, 'models/vad.gguf'), 'bad')
  await install(options)
  assert.deepEqual(requested, ['vad'])
  assert.equal((await hexFiles(locations, catalog))?.command, exe)
  assert.equal(readFileSync(join(support, 'config.json'), 'utf8'), 'unrelated model')
  assert.equal(readFileSync(join(support, 'models/vad.gguf'), 'utf8'), 'bad')
})

test('a corrupt archive never unpacks, and a failed signature check never publishes a command', async t => {
  const { locations, options } = fixture(t)
  for (const body of ['invalid', 'short', 'oversize']) {
    let opened = false
    await assert.rejects(install({ ...options, get: async () => new Response(body), unpack: async () => { opened = true } }))
    assert.equal(opened, false)
  }
  await assert.rejects(install({ ...options, unpack: async () => { throw Error('signature') } }), /signature/)
  assert.equal(existsSync(join(locations.managed, 'Hex.app')), false)
  assert.deepEqual(readdirSync(locations.managed), [])
})

test('offline or corrupt model download keeps completed parts private and retries only what is missing', async t => {
  const { locations, options, requested } = fixture(t)
  let attempt = 0
  const setup = new HexSetup(signal => installHex(signal, { ...options, get: async url => {
    requested.push(url)
    if (url === 'vad' && ++attempt === 1) return new Response('offline', { status: 503 })
    if (url === 'vad' && attempt === 2) return new Response('bad')
    return new Response(url)
  } }))
  for (let i = 0; i < 2; i++) {
    const result = setup.start()
    assert.equal(setup.start(), result)
    assert.equal(setup.state, 'installing')
    await result
    assert.equal(setup.state, 'failed')
    assert.equal(await hexFiles(locations, catalog), null)
    assert.deepEqual(readdirSync(locations.managed).sort(), ['Hex.app', 'speech.gguf'])
  }
  await setup.start()
  assert.equal(setup.state, 'ready')
  assert.deepEqual(requested, ['archive', 'speech', 'vad', 'vad', 'vad'])
  assert.ok(await hexFiles(locations, catalog))
})

test('closing the host aborts the download, cleans the transfer and prevents a restart', async t => {
  const { options, locations } = fixture(t)
  const fetching = Promise.withResolvers<void>()
  let requests = 0
  const setup = new HexSetup(signal => installHex(signal, { ...options, get: async (_url, stop) => {
    requests++
    fetching.resolve()
    return new Promise((_resolve, reject) => stop.addEventListener('abort', () => reject(stop.reason), { once: true }))
  } }))
  const running = setup.start()
  await fetching.promise
  await setup.close()
  await running
  await setup.start()
  assert.equal(requests, 1)
  assert.deepEqual(readdirSync(locations.managed), [])
})
