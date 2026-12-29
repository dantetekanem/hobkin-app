import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { COMMANDS } from '../../shared/commands/registry.ts'
import { runCommand } from '../src/commands.ts'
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

test('only the installed Mac window can request an optional Hex download', async () => {
  const release = { repo: '/Applications/hobkin.app/Contents/Resources/app', live: true, real: true, dev: false, platform: 'darwin', arch: 'arm64' }
  assert.ok(packagedHex(release))
  for (const change of [{ live: false }, { real: false }, { dev: true }, { repo: '/checkout' }, { repo: '/stage/app' }, { arch: 'x64' }, { platform: 'linux' }]) {
    assert.equal(packagedHex({ ...release, ...change }), false)
  }
  assert.equal(COMMANDS['setup.install-hex'].outside, true)
  assert.equal('hobkin' in COMMANDS['setup.install-hex'], false)
  const handlers = { 'setup.install-hex': () => assert.fail('not a window press') }
  const attempt = await runCommand(handlers, 'setup.install-hex', {})
  assert.ok(!attempt.ok && attempt.error.code === 'unavailable')
})

test('setup, skipping, relaunch and checking existing files never start Hex', async t => {
  const { root, locations, options, requested } = fixture(t)
  const events: string[] = []
  const open = () => new HexSetup({
    available: async () => Boolean(await hexFiles(locations, catalog)),
    install: signal => installHex(signal, options),
    changed: state => events.push(state),
  })
  const setup = open()
  assert.equal(setup.state, 'unchecked')
  assert.equal(await setup.check(), 'missing')
  await setup.close()
  const settings = open()
  assert.equal(await settings.check(), 'missing')
  assert.deepEqual(requested, [])
  assert.deepEqual(readdirSync(root), [])
  await settings.start()
  await settings.close()
  const again = open()
  assert.equal(await again.check(), 'ready')
  await again.close()
  assert.deepEqual(events, ['missing', 'missing', 'installing', 'ready', 'ready'])
  assert.deepEqual(requested, ['archive', 'speech', 'vad'])
})

test('a late read cannot override a press, completion or shutdown, and concurrent reads share one check', async () => {
  const reads: ReturnType<typeof Promise.withResolvers<boolean>>[] = []
  const events: string[] = []
  const done = Promise.withResolvers<void>()
  const setup = new HexSetup({
    available: () => {
      const read = Promise.withResolvers<boolean>()
      reads.push(read)
      return read.promise
    },
    install: () => done.promise,
    changed: state => events.push(state),
  })
  const first = setup.check()
  const second = setup.check()
  assert.equal(reads.length, 1)
  reads[0]!.resolve(false)
  assert.deepEqual(await Promise.all([first, second]), ['missing', 'missing'])
  const stale = setup.check()
  const installing = setup.start()
  assert.equal(await setup.check(), 'installing')
  done.resolve()
  await installing
  reads[1]!.resolve(false)
  assert.equal(await stale, 'ready')
  const last = setup.check()
  await setup.close()
  reads[2]!.resolve(false)
  await last
  assert.deepEqual(events, ['missing', 'installing', 'ready'])
})

test('Hex progress counts bytes across missing files only, throttles chunks and waits for verification', async t => {
  const { options, requested } = fixture(t)
  const events: string[] = []
  const setup = new HexSetup({
    available: async () => false,
    changed: (state, progress) => events.push(progress === undefined ? state : String(progress)),
    install: (signal, progress) => installHex(signal, { ...options, progress }),
  })
  await setup.check()
  await setup.start()
  // 7, 6 and 3 bytes. Downloading the last byte alone does not make the files ready.
  assert.deepEqual(events, ['missing', '0', '43', '81', 'verifying', 'ready'])
  assert.equal(setup.progress, undefined)

  // A pre-existing app and a verified model don't count toward this transfer.
  const partial = fixture(t)
  partial.app(join(partial.root, 'System'))
  partial.save(join(partial.locations.models, 'speech.gguf'), 'speech')
  const body = 'x'.repeat(500)
  const steps: (number | string)[] = []
  await install({
    ...partial.options,
    catalog: { ...catalog, weights: [catalog.weights[0]!, { ...catalog.weights[1]!, ...pin(body) }] },
    get: async url => {
      assert.equal(url, 'vad')
      return new Response(new ReadableStream({
        start(controller) {
          for (let n = 0; n < body.length; n++) controller.enqueue(new Uint8Array([120]))
          controller.close()
        },
      }))
    },
    progress: value => steps.push(value),
  })
  assert.deepEqual(steps, [...Array.from({ length: 99 }, (_, i) => i + 1), 'verifying'])
  assert.deepEqual(requested, ['archive', 'speech', 'vad'])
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
  const events: string[] = []
  const setup = new HexSetup({
    available: async () => Boolean(await hexFiles(locations, catalog)),
    changed: (state, progress) => events.push(progress === undefined ? state : String(progress)),
    install: (signal, progress) => installHex(signal, { ...options, progress, get: async url => {
      requested.push(url)
      if (url === 'vad' && ++attempt === 1) return new Response('offline', { status: 503 })
      if (url === 'vad' && attempt === 2) return new Response('bad')
      return new Response(url)
    } }),
  })
  await setup.check()
  for (let i = 0; i < 2; i++) {
    const result = setup.start()
    assert.equal(setup.start(), result)
    assert.equal(setup.state, 'installing')
    await result
    assert.equal(await setup.check(), 'failed')
    assert.equal(attempt, i + 1)
    assert.equal(await hexFiles(locations, catalog), null)
    assert.deepEqual(readdirSync(locations.managed).sort(), ['Hex.app', 'speech.gguf'])
  }
  await setup.start()
  assert.equal(setup.state, 'ready')
  assert.deepEqual(events, ['missing', '0', '43', '81', 'failed', '0', 'verifying', 'failed', '0', 'verifying', 'ready'])
  assert.deepEqual(requested, ['archive', 'speech', 'vad', 'vad', 'vad'])
  assert.ok(await hexFiles(locations, catalog))
})

test('closing the host aborts the download, cleans the transfer and prevents a restart', async t => {
  const { options, locations } = fixture(t)
  const fetching = Promise.withResolvers<void>()
  let requests = 0
  const setup = new HexSetup({
    available: async () => false,
    install: signal => installHex(signal, { ...options, get: async (_url, stop) => {
      requests++
      fetching.resolve()
      return new Promise((_resolve, reject) => stop.addEventListener('abort', () => reject(stop.reason), { once: true }))
    } }),
  })
  await setup.check()
  const running = setup.start()
  await fetching.promise
  await setup.close()
  await running
  await setup.start()
  assert.equal(requests, 1)
  assert.deepEqual(readdirSync(locations.managed), [])
})
