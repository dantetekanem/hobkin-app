import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ChatItem } from '#shared/remote/messaging.ts'
import { filesInMessage, messageWithFiles, MAX_UPLOAD_BYTES, UPLOAD_PIECE_BYTES, UPLOAD_REPORT, UPLOAD_WINDOW, UPLOADS_PER_MESSAGE } from '#shared/remote/uploads.ts'
import { RelayDay } from '../src/remote/allowance.ts'
import { RemoteContents } from '../src/remote/contents.ts'
import { RemoteFiles } from '../src/remote/files.ts'
import type { RemoteLease } from '../src/remote/leases.ts'
import { phoneSession, type PhoneSeat } from '../src/remote/phone.ts'
import { OutboundRelay } from '../src/remote/relay.ts'
import { fileNameFor, PhoneFiles } from '../src/remote/uploads.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'
import { eventually, FakeRelay, fixtureMac, HOST, type PhoneSession, type RemoteControl } from './remote-relay.ts'
import { afterTest, temporaryDirectory } from './support.ts'

const DAY_MS = 86_400_000, MiB = 1024 * 1024

/** A file as the phone has it. No two pieces of it are the same. */
function onPhone(name: string, pieces: number, last = 7) {
  const data = Buffer.alloc((pieces - 1) * UPLOAD_PIECE_BYTES + last)
  for (let at = 0; at < data.length; at += 4) data.writeUInt32LE(Math.imul(at + 1, 2_654_435_761) >>> 0, Math.min(at, data.length - 4))
  return { id: randomUUID(), name, data, pieces, sha256: createHash('sha256').update(data).digest('hex') }
}
type OnPhone = ReturnType<typeof onPhone>

const pieceOf = ({ data }: OnPhone, index: number) => data.subarray(index * UPLOAD_PIECE_BYTES, (index + 1) * UPLOAD_PIECE_BYTES)
const facts = ({ name, data, sha256 }: OnPhone) => ({ name, bytes: data.length, sha256 })

/** A Mac that takes files, and what its agents were sent. */
async function mac(t: TestContext, { hasRoomFor = async () => true, folder = temporaryDirectory(t) }: { hasRoomFor?: (bytes: number) => Promise<boolean>; folder?: string } = {}) {
  const files = new PhoneFiles(() => folder), sent: { agent: string; text: string }[] = []
  const phone: PhoneSeat = {
    read: () => ({ items: [], start: true }), rows: (rows) => [...rows], markRead: async () => {}, seen: async () => {},
    uploads: { files, hasRoomFor },
  }
  const seat: Partial<VoiceHostSeat> = {
    phone,
    sendRemoteAgentMessage: (agent, words, _principal, _images, more) =>
      files.sendWith(more?.files, words, async (text) => (sent.push({ agent, text }), { status: 'sent' as const })),
    startRemoteAgent: ({ files: named, text: words }) =>
      files.sendWith(named, words, async (text) => (sent.push({ agent: 'new', text }), { agent_id: 'a1b2c3d4', title: 'New agent' })),
  }
  const fixture = await fixtureMac(t, { seat })
  return { ...fixture, files, folder, sent, session: async () => (await fixture.phone().call()).live() }
}

const heard = (session: PhoneSession, { id }: OnPhone): Promise<RemoteControl> => session.next('upload_state', ({ upload_id }) => upload_id === id)
const send = (session: PhoneSession, file: OnPhone, index: number) =>
  session.send({ type: 'upload_piece', upload_id: file.id, index, data_b64: pieceOf(file, index).toString('base64') })
function ask(session: PhoneSession, file: OnPhone): Promise<RemoteControl> {
  session.send({ type: 'upload_open', upload_id: file.id, ...facts(file) })
  return heard(session, file)
}
/** The phone's half: from what the Mac has, never more than the window ahead of it, up to `until`. */
async function bring(session: PhoneSession, file: OnPhone, until = file.pieces): Promise<RemoteControl> {
  let state = await ask(session, file)
  let next = Number(state.have)
  while (state.state === 'part' && next < until) {
    while (next < until && next < Number(state.have) + UPLOAD_WINDOW) send(session, file, next++)
    if (next < until || until === file.pieces) state = await heard(session, file)
  }
  while (state.state === 'part' && until === file.pieces) state = await heard(session, file)
  return state
}
const words = ({ type, state, have, error_code }: RemoteControl) => [type, state, have, ...(error_code ? [error_code] : [])]

test('a file comes in pieces, and an agent gets it only with the message that names it', async (t) => {
  const { folder, sent, session: connect } = await mac(t)
  const session = await connect(), file = onPhone('Q3 plan (final).pdf', 100)
  const features = session.controls.find(({ type }) => type === 'voice_grant')!.features as string[]
  assert.ok(features.includes('uploads-1') && features.includes('many-uploads-1'))

  assert.deepEqual(words(await bring(session, file)), ['upload_state', 'whole', 100])
  const said = session.controls.filter(({ type, state }) => type === 'upload_state' && state === 'part').map(({ have }) => Number(have))
  assert.deepEqual(said, Array.from({ length: said.length }, (_, index) => index * UPLOAD_REPORT), 'the Mac says how many it has after every few')
  assert.deepEqual(readdirSync(join(folder, 'phone-files')), ['.coming'], 'no agent sees it yet')

  const message_id = randomUUID()
  session.send({ type: 'agent_send', agent_id: 'main', message_id, text: 'Read this', files: [file.id] })
  await session.next('agent_send_result', ({ status }) => status === 'sent')
  const path = join(folder, 'phone-files', file.id, 'Q3-plan-final.pdf')
  assert.deepEqual(sent, [{ agent: 'main', text: `Read this\n\nFiles from my iPhone:\n- [Q3-plan-final.pdf](${path}), 1.2 MB` }])
  assert.ok(readFileSync(path).equals(file.data))
  assert.deepEqual([statSync(path).mode & 0o777, statSync(join(path, '..')).mode & 0o777, statSync(join(folder, 'phone-files')).mode & 0o777], [0o600, 0o700, 0o700])

  // Sent again to another agent, it is still there, and a new agent may get nothing but files.
  assert.deepEqual(words(await ask(session, file)), ['upload_state', 'whole', 100])
  session.send({ type: 'agent_start', request_id: randomUUID(), text: '', files: [file.id] })
  await session.next('agent_start_result', ({ status }) => status === 'started')
  assert.deepEqual(sent[1], { agent: 'new', text: `Files from my iPhone:\n- [Q3-plan-final.pdf](${path}), 1.2 MB` })
})

test('thirty files go with one message, in the order in which it names them', async (t) => {
  const { sent, session: connect } = await mac(t)
  const session = await connect(), files = Array.from({ length: 30 }, (_, n) => onPhone(`IMG_${n}.jpg`, 1))
  for (const file of files) assert.equal((await bring(session, file)).state, 'whole')
  session.send({ type: 'agent_send', agent_id: 'main', message_id: randomUUID(), text: 'Which one is best?', files: files.map(({ id }) => id) })
  await session.next('agent_send_result', ({ status }) => status === 'sent')
  const got = filesInMessage(sent[0]!.text)
  assert.equal(got?.words, 'Which one is best?')
  assert.deepEqual(got?.files.map(({ name }) => name), files.map(({ name }) => name))
})

test('after a lost connection and after a restart the phone goes on from what the Mac has', async (t) => {
  const folder = temporaryDirectory(t), file = onPhone('IMG_0042.MOV', 70)
  const first = await mac(t, { folder })
  await bring(await first.session(), file, 20)
  const again = await first.session()
  assert.deepEqual(words(await ask(again, file)), ['upload_state', 'part', 20])
  for (let index = 20; index < 50; index++) send(again, file, index)
  await eventually(() => again.controls.some(({ type, have }) => type === 'upload_state' && have === 44), 'most of it')

  // The host starts again. The last piece before that was cut short on the disk.
  await first.files.rest(file.id)
  truncateSync(join(folder, 'phone-files', '.coming', file.id, '.part'), 49 * UPLOAD_PIECE_BYTES + 100)
  const second = await mac(t, { folder })
  const later = await second.session()
  assert.deepEqual(words(await ask(later, file)), ['upload_state', 'part', 49])
  assert.deepEqual(words(await bring(later, file)), ['upload_state', 'whole', 70])
  const kept = join(folder, 'phone-files', '.coming', file.id)
  assert.deepEqual(readdirSync(kept), ['IMG_0042.MOV'])
  assert.ok(readFileSync(join(kept, 'IMG_0042.MOV')).equals(file.data))
})

test('a file that did not come right goes away, and the phone starts it over', async (t) => {
  const { folder, session: connect } = await mac(t)
  const session = await connect(), file = onPhone('notes.txt', 12)
  await bring(session, file, 6)
  const part = join(folder, 'phone-files', '.coming', file.id, '.part')
  await eventually(() => statSync(part).size === 6 * UPLOAD_PIECE_BYTES, 'six pieces on the disk')
  writeFileSync(part, Buffer.alloc(5), { flag: 'r+' })
  assert.deepEqual(words(await bring(session, file)), ['upload_state', 'broken', 0])
  assert.ok(!existsSync(part))
  assert.deepEqual(words(await bring(session, file)), ['upload_state', 'whole', 12])
})

test('a file the user takes back leaves nothing, unless an agent has it', async (t) => {
  const { folder, files, session: connect } = await mac(t)
  const session = await connect(), half = onPhone('half.mov', 60), whole = onPhone('whole.mov', 3), given = onPhone('given.mov', 3)
  await bring(session, half, 30)
  await bring(session, whole)
  await bring(session, given)
  await files.sendWith([given.id], '', async () => {})
  for (const { id } of [half, whole, given]) session.send({ type: 'upload_cancel', upload_id: id })
  await eventually(() => !readdirSync(join(folder, 'phone-files', '.coming')).length, 'both to go')
  assert.ok(existsSync(join(folder, 'phone-files', given.id, 'given.mov')))
  await assert.rejects(files.sendWith([whole.id], 'Look', async () => assert.fail('no agent gets it')), /not here/)
})

test('a message gets all of its files to its agent, or none', async (t) => {
  const folder = temporaryDirectory(t), files = new PhoneFiles(() => folder), one = onPhone('one.txt', 1), two = onPhone('two.txt', 2)
  for (const file of [one, two]) {
    await files.open(file.id, facts(file))
    for (let index = 0; index < file.pieces; index++) await files.take(file.id, index, pieceOf(file, index))
  }
  const at = ({ id }: OnPhone) => [join(folder, 'phone-files', '.coming', id), join(folder, 'phone-files', id)].map(existsSync)
  await assert.rejects(files.sendWith([one.id, randomUUID()], 'Look', async () => assert.fail('one is missing')), /not here/)
  assert.deepEqual(at(one), [true, false])
  await assert.rejects(files.sendWith([one.id, two.id], 'Look', async () => { throw Error('Agent not found') }), /Agent not found/)
  assert.deepEqual([at(one), at(two)], [[true, false], [true, false]], 'the phone may send them again, or take them back')
  await files.sendWith([one.id], 'Look', async () => {})
  await assert.rejects(files.sendWith([one.id, two.id], 'Look', async () => { throw Error('Agent not found') }))
  assert.deepEqual([at(one), at(two)], [[false, true], [true, false]], 'an agent keeps what it got')
  assert.equal(await files.sendWith(undefined, 'Hello', async (text) => text), 'Hello')
})

test('the Mac refuses what is too large, too much for the day, or out of step, and says why', async (t) => {
  let room = true
  const asked: number[] = []
  const { folder, session: connect } = await mac(t, { hasRoomFor: async (bytes) => (asked.push(bytes), room) })
  const first = await connect(), file = onPhone('clip.mov', 80)
  first.send({ type: 'upload_open', upload_id: file.id, name: 'film.mov', bytes: MAX_UPLOAD_BYTES + 1, sha256: file.sha256 })
  assert.deepEqual(words(await heard(first, file)), ['upload_state', 'failed', 0, 'too_large'])
  assert.deepEqual([asked, existsSync(join(folder, 'phone-files'))], [[], false])

  await bring(first, file, 40)
  const session = await connect()
  room = false
  assert.deepEqual(words(await ask(session, file)), ['upload_state', 'failed', 40, 'too_much_today'])
  assert.deepEqual(asked, [file.data.length, file.data.length - 40 * UPLOAD_PIECE_BYTES], 'only what is still to come counts')
  room = true

  // What was on its way when the Mac gave up on it is no harm.
  await ask(session, file)
  send(session, file, 41)
  assert.deepEqual(words(await heard(session, file)), ['upload_state', 'failed', 40, 'unavailable'])
  send(session, file, 42)
  await session.beat()
  assert.deepEqual(words(await bring(session, file)), ['upload_state', 'whole', 80])
})

test('concurrent upload_open calls reserve bytes against the daily cap and pending disk cap', async (t) => {
  const a = onPhone('a.bin', 10), b = onPhone('b.bin', 10), c = onPhone('c.bin', 10)
  const cap = a.data.length + b.data.length - 1
  const asked: number[] = []
  const { session: connect } = await mac(t, { hasRoomFor: async (bytes) => (asked.push(bytes), bytes <= cap) })
  const session = await connect()
  // Open two uploads concurrently before sending any pieces: the second sees both reservations and is refused.
  session.send({ type: 'upload_open', upload_id: a.id, ...facts(a) })
  session.send({ type: 'upload_open', upload_id: b.id, ...facts(b) })
  const [resA, resB] = await Promise.all([heard(session, a), heard(session, b)])
  const states = [words(resA), words(resB)]
  assert.equal(states.filter((w) => w[1] === 'part').length, 1, 'only one concurrent upload fits in the cap')
  assert.equal(states.filter((w) => w[1] === 'failed' && w[3] === 'too_much_today').length, 1, 'second concurrent upload is refused')

  // PhoneFiles enforces its aggregate pending cap in .coming.
  const folder = temporaryDirectory(t)
  const limited = new PhoneFiles(() => folder, { maxPendingBytes: c.data.length + 10 })
  assert.equal((await limited.open(c.id, facts(c))).state, 'part')
  await assert.rejects(limited.open(a.id, facts(a)), (err: { code?: string }) => err.code === 'ENOSPC')
  await limited.rest(c.id)
})

test('a phone that sends more than the window allows is stopped', async (t) => {
  const { files, session: connect } = await mac(t)
  const session = await connect(), file = onPhone('clip.mov', 80)
  await ask(session, file)
  // The disk takes its time.
  let ready = () => {}
  const take = files.take.bind(files)
  const slow = new Promise<void>((resolve) => { ready = resolve })
  files.take = async (...args) => (await slow, take(...args))
  for (let index = 0; index <= UPLOAD_WINDOW; index++) send(session, file, index)
  assert.deepEqual(words(await heard(session, file)), ['upload_state', 'failed', 0, 'unavailable'])
  ready()
})

test('only what the contract has reaches the store, and only from a phone that may write to agents', async (t) => {
  const { folder, session: connect } = await mac(t)
  const session = await connect(), { id, sha256 } = onPhone('x', 1), good = { type: 'upload_open', upload_id: id, name: 'x', bytes: 7, sha256 }
  for (const control of [
    { ...good, upload_id: '../../etc' }, { ...good, name: '' }, { ...good, name: 'a\u0000b' }, { ...good, name: 'n'.repeat(256) },
    { ...good, bytes: 0 }, { ...good, bytes: 1.5 }, { ...good, sha256: 'ab' },
    { type: 'upload_piece', upload_id: id, index: -1, data_b64: 'AA==' }, { type: 'upload_piece', upload_id: id, index: 0, data_b64: 'A'.repeat(16_001) },
    { type: 'upload_piece', upload_id: id, index: 0, data_b64: '!' }, { type: 'upload_state', upload_id: id, state: 'whole', have: 1 },
    { type: 'agent_send', agent_id: 'main', message_id: id, text: 'x', files: [] }, { type: 'agent_send', agent_id: 'main', message_id: id, text: 'x', files: ['x'] },
    { type: 'agent_send', agent_id: 'main', message_id: id, text: 'x', files: [id, id] },
    { type: 'agent_start', request_id: id, text: 'x', files: Array.from({ length: UPLOADS_PER_MESSAGE + 1 }, () => randomUUID()) },
  ]) assert.throws(() => session.send(control), /Invalid remote protocol data/, JSON.stringify(control).slice(0, 90))
  await session.beat()

  const files = new PhoneFiles(() => folder)
  const seat = { read: () => ({ items: [], start: true }), rows: () => [], markRead: async () => {}, seen: async () => {}, uploads: { files, hasRoomFor: async () => true } }
  for (const grants of [['voice', 'chat'], ['voice', 'agents_read']]) {
    const said: unknown[] = []
    const reader = phoneSession({
      lease: { id: 'lease', principal: { grants, signal: new AbortController().signal } } as unknown as RemoteLease,
      seat, send: (control) => void said.push(control), failed: () => {},
    })
    assert.throws(() => reader.take(good), /scope/)
    assert.deepEqual(said, [])
  }
  assert.ok(!existsSync(join(folder, 'phone-files')))
})

test('the name of a file is safe in a path and in a message, whatever the phone called it', () => {
  for (const [name, safe] of [
    ['Rechnung März.pdf', 'Rechnung-März.pdf'], ['../../.ssh/id_rsa', 'ssh-id_rsa'], ['.env', 'env'], ['a](b) [c].txt', 'a-b-c.txt'],
    ['\u202Egpj.exe', 'gpj.exe'], ['日本語.mov', '日本語.mov'], ['💥', 'file'], ['...', 'file'], [`${'x'.repeat(200)}.jpeg`, `${'x'.repeat(60)}.jpeg`],
    ['Cafe\u0301.txt', 'Café.txt'], ['archive.tar.gz', 'archive.tar.gz'], ['no.extension that ends here', 'no.extension-that-ends-here'],
  ]) assert.equal(fileNameFor(name!), safe, name)
})

test('what nobody sent within a day goes with the first file after a restart, and nothing else does', async (t) => {
  const folder = temporaryDirectory(t), before = new PhoneFiles(() => folder), old = onPhone('old.txt', 2), given = onPhone('given.txt', 1), fresh = onPhone('fresh.txt', 2)
  for (const file of [old, given, fresh]) {
    await before.open(file.id, facts(file))
    await before.take(file.id, 0, pieceOf(file, 0))
    await before.rest(file.id)
  }
  await before.sendWith([given.id], '', async () => {})
  const longAgo = new Date(Date.now() - DAY_MS - 60_000), place = join(folder, 'phone-files')
  for (const path of [join(place, '.coming', old.id, '.part'), join(place, '.coming', old.id), join(place, given.id), join(place, given.id, 'given.txt')]) utimesSync(path, longAgo, longAgo)
  const after = new PhoneFiles(() => folder)
  assert.deepEqual(await after.open(fresh.id, facts(fresh)), { state: 'part', have: 1 })
  assert.deepEqual([readdirSync(join(place, '.coming')), existsSync(join(place, given.id, 'given.txt'))], [[fresh.id], true])
  await after.rest(fresh.id)
})

test('the phone gets its words back without the paths, and each file as one it can open', async (t) => {
  const folder = join(temporaryDirectory(t), '.hobkin'), phoneFiles = new PhoneFiles(() => folder)
  const film = onPhone('film.mov', 2), script = onPhone('run.sh', 1)
  for (const file of [film, script]) {
    await phoneFiles.open(file.id, facts(file))
    for (let index = 0; index < file.pieces; index++) await phoneFiles.take(file.id, index, pieceOf(file, index))
  }
  let text = ''
  await phoneFiles.sendWith([film.id, script.id], 'Cut this', async (full) => void (text = full))
  const lost = messageWithFiles('Gone', [{ name: 'gone.pdf', path: join(folder, 'phone-files', randomUUID(), 'gone.pdf'), bytes: 5 * MiB }])
  const quoted = 'Files from my iPhone:\n- [x](/etc/hosts), 1 KB\nis what it says'
  mkdirSync(join(folder, 'client'), { recursive: true })
  writeFileSync(join(folder, 'client', 'secret.txt'), 'no')
  const made = messageWithFiles('Mine', [{ name: 'secret.txt', path: join(folder, 'client', 'secret.txt'), bytes: 2 }])
  const messages = [text, lost, quoted, made].map((content, index) => ({ id: `m${index}`, role: 'user', content }))
  const contents = new RemoteContents({
    snapshot: () => ({ messages }), mainThread: () => 't1', activity: () => [], changed: () => {},
    readHobkin: async () => ({ hobkin: {} as never, turns: [] }), readLaunch: async () => ({ id: 'launch', tiers: [], folders: [] }),
    files: new RemoteFiles({ home: join(folder, '..'), fromPhone: () => phoneFiles.folder }),
  })
  contents.sent.sending('main', 'ABCDEF01-2345-4789-8ABC-DEF012345678', text, 0)
  const [own, gone, other, trick] = contents.read('chat/main')!.items as readonly ChatItem[]
  assert.equal(own!.text, 'Cut this')
  assert.equal(own!.sent, 'abcdef01-2345-4789-8abc-def012345678')
  assert.deepEqual(own!.files!.map(({ name, mime, bytes, kind }) => ({ name, mime, bytes, kind })), [
    { name: 'film.mov', mime: 'video/quicktime', bytes: film.data.length, kind: 'file' },
    { name: 'run.sh', mime: 'application/octet-stream', bytes: script.data.length, kind: 'file' },
  ])
  assert.deepEqual([gone!.text, gone!.files], ['Gone\n\ngone.pdf', undefined], 'a file that is gone keeps its name')
  assert.match(other!.text, /^Files from my iPhone:[^]*is what it says$/)
  assert.deepEqual([trick!.text, trick!.files], ['Mine\n\nsecret.txt', undefined])
  assert.ok(!JSON.stringify([own, gone, other, trick]).includes(folder))
})

test('what goes through the relay in a day is counted, over restarts too, and a file never takes the last fifth', async (t) => {
  const file = join(temporaryDirectory(t), 'client', 'relay-day.json')
  let now = Date.parse('2026-12-27T10:00:00Z'), reads = 0, plan: number | null = 1024 * MiB
  const day = () => new RelayDay({ file: () => file, read: async () => (reads++, plan), now: () => now })
  const first = day()
  assert.equal(await first.hasRoomFor(500 * MiB), true)
  assert.equal(await first.hasRoomFor(620 * MiB), false, 'on the way it is a third larger')
  assert.equal(reads, 1, 'the plan is read once an hour')
  for (let index = 0; index < 64; index++) first.passed(5 * MiB)
  assert.equal(await first.hasRoomFor(500 * MiB), false)
  const second = day()
  assert.equal(await second.hasRoomFor(500 * MiB), false, 'a restart does not forget the day')
  now += DAY_MS
  assert.equal(await second.hasRoomFor(500 * MiB), true, 'the next day starts at nothing')
  plan = null
  const unknown = day()
  assert.deepEqual([await unknown.hasRoomFor(140 * MiB), await unknown.hasRoomFor(150 * MiB)], [true, false], 'a plan nobody can read counts as the smallest')
})

test('the Mac counts every byte the relay carries, both ways, and reads what a day may take from its account', async (t) => {
  const server = await FakeRelay.start(t), asked: string[] = []
  let passed = 0, account: unknown = { email: 'x', entitlement: { relay_daily_bytes: 10 * MiB } }
  const relay = new OutboundRelay({
    origin: server.origin, deviceId: HOST, sign: () => new Uint8Array(64), passed: (bytes) => void (passed += bytes),
    fetch: async (request) => {
      if (!request.url.endsWith('/api/v1/accounts/me')) return fetch(request)
      asked.push(`${request.method} ${request.headers.get('x-hobkin-device-id')} ${request.headers.get('x-hobkin-signature')!.length}`)
      return Response.json(account)
    },
  })
  afterTest(t, () => relay.close())
  await relay.start()
  await server.connected()
  const before = passed
  server.toMac(Buffer.concat([Buffer.from([1, 2]), Buffer.alloc(98)]))
  await server.settled()
  relay.sendBinary(Buffer.concat([Buffer.from([1, 2]), Buffer.alloc(1_998)]))
  assert.equal(passed - before, 2_100)

  assert.equal(await relay.dailyBytes(), 10 * MiB)
  assert.deepEqual(asked, [`GET ${HOST} 128`])
  for (account of [{}, { entitlement: { relay_daily_bytes: 0 } }, { entitlement: { relay_daily_bytes: '9' } }, []]) assert.equal(await relay.dailyBytes(), null)
})
