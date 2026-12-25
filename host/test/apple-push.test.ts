import assert from 'node:assert/strict'
import { createDecipheriv, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders, type ServerHttp2Stream } from 'node:http2'
import { test, type TestContext } from 'node:test'
import { PHONE_WORDS_MAX } from '#shared/protocol/hobkins.ts'
import { sealNotice, type NoticePhone } from '#shared/remote/notices.ts'
import { appleKey, ApplePush } from '../src/remote/apple-push.ts'
import { afterTest } from './support.ts'

const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const line = `TEAMTEAM01.KEYKEYKEY1.${pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}`
const phone: NoticePhone = { token: 'ab'.repeat(32), environment: 'sandbox', key: '0f'.repeat(32) }
const notice = { agent: 'a1b2c3d4', title: 'Deploy the site', text: 'The deploy failed. Shall I roll back?', at: 1_800_000_000_000 }

/** Apple's push service, which answers each request with the next of `answers`. */
async function apple(t: TestContext, ...answers: { status: number; reason?: string }[]) {
  const got: { headers: IncomingHttpHeaders; body: string }[] = []
  const server = createServer()
  server.on('stream', (stream: ServerHttp2Stream, headers) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    stream.on('end', () => {
      got.push({ headers, body: Buffer.concat(chunks).toString() })
      const answer = answers.shift()
      if (!answer) return
      stream.respond({ ':status': answer.status })
      stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : '')
    })
  })
  afterTest(t, () => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  return { got, origins: { sandbox: origin, production: 'http://127.0.0.1:1' } }
}

/** What the phone's app reads with its key. */
function opened(sealed: string, key: string): unknown {
  const bytes = Buffer.from(sealed, 'base64'), open = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), bytes.subarray(0, 12))
  open.setAAD(Buffer.from('hobkin-notice-v1'))
  open.setAuthTag(bytes.subarray(-16))
  return JSON.parse(Buffer.concat([open.update(bytes.subarray(12, -16)), open.final()]).toString())
}

test("Apple gets a fixed text and a sealed part of one length, and the phone's key opens it", async (t) => {
  const { got, origins } = await apple(t, { status: 200 }, { status: 200 })
  const push = new ApplePush({ key: appleKey(line), origins })
  const longest = { agent: 'x'.repeat(64), title: '"'.repeat(80), text: '€'.repeat(PHONE_WORDS_MAX), at: 1 }
  assert.equal((await push.send(phone, notice)).outcome, 'taken')
  assert.equal((await push.send(phone, longest)).outcome, 'taken')

  const [first, second] = got.map(({ body }) => JSON.parse(body) as { aps: unknown; sealed: string })
  assert.deepEqual(first!.aps, { alert: { title: 'Hobkin', body: 'An agent needs you.' }, sound: 'default', 'mutable-content': 1 })
  assert.deepEqual(first!.aps, second!.aps)
  assert.deepEqual(opened(first!.sealed, phone.key), { v: 1, ...notice })
  assert.deepEqual(opened(second!.sealed, phone.key), { v: 1, ...longest })
  assert.throws(() => opened(first!.sealed, 'ee'.repeat(32)))

  const [{ body, headers }] = got as [(typeof got)[0], ...typeof got]
  assert.equal(body.length, got[1]!.body.length)
  assert.ok(Buffer.byteLength(body) <= 4_096, 'Apple takes no more')
  for (const word of [notice.agent, notice.title, 'roll back', String(notice.at)]) assert.ok(!(body + JSON.stringify(headers)).includes(word), word)
  assert.equal(headers[':path'], `/3/device/${phone.token}`)
  assert.equal(headers['apns-topic'], 'dev.hobkin.remote')
  assert.equal(headers['apns-push-type'], 'alert')
  assert.equal(headers['apns-expiration'], String(notice.at / 1000 + 12 * 3600))
  assert.notEqual(headers['apns-collapse-id'], got[1]!.headers['apns-collapse-id'])
})

test('two texts sealed with one key never look alike', () => {
  assert.notEqual(sealNotice(phone.key, notice), sealNotice(phone.key, notice))
})

test("a request carries a token signed with the developer's key, made again when Apple calls it too old", async (t) => {
  const { got, origins } = await apple(t, { status: 200 }, { status: 200 }, { status: 403, reason: 'ExpiredProviderToken' }, { status: 200 }, { status: 200 })
  let now = 1_800_000_000_000
  const push = new ApplePush({ key: appleKey(line), origins, now: () => now })
  const bearer = (at: number) => String(got[at]!.headers.authorization).replace(/^bearer /, '')
  await push.send(phone, notice)
  await push.send(phone, notice)
  assert.equal(bearer(0), bearer(1), 'Apple wants one for at least twenty minutes')
  const [head, claims, signature] = bearer(0).split('.') as [string, string, string]
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'KEYKEYKEY1' })
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), { iss: 'TEAMTEAM01', iat: now / 1000 })
  const verified = verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey(pair.privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
  assert.ok(verified)

  now += 1_000
  assert.equal((await push.send(phone, notice)).outcome, 'taken')
  assert.equal(bearer(2), bearer(0))
  assert.notEqual(bearer(3), bearer(2))
  now += 45 * 60_000
  await push.send(phone, notice)
  assert.notEqual(bearer(4), bearer(3))
})

test('what Apple answers says whether the phone is gone, the message is refused, or it can go later', async (t) => {
  const { origins } = await apple(t, { status: 410, reason: 'Unregistered' }, { status: 400, reason: 'BadDeviceToken' }, { status: 429, reason: 'TooManyRequests' }, { status: 503 },
    { status: 403, reason: 'InvalidProviderToken' }, { status: 400, reason: 'TopicDisallowed' })
  const push = new ApplePush({ key: appleKey(line), origins, waitMs: 150 })
  const answers = []
  for (let at = 0; at < 7; at++) answers.push(await push.send(phone, notice))
  assert.deepEqual(answers.map(({ outcome }) => outcome), ['gone', 'gone', 'later', 'later', 'refused', 'refused', 'later'])
  assert.equal(answers[4]!.reason, 'InvalidProviderToken')
  assert.equal((await push.send({ ...phone, environment: 'production' }, notice)).outcome, 'later', 'nobody answers there')
})

test('a line that is no key is no key', () => {
  for (const wrong of ['', 'TEAMTEAM01.KEYKEYKEY1', 'team.key.AAAA', line.replace('TEAMTEAM01', 'x')]) assert.throws(() => appleKey(wrong), /Apple key/)
})
