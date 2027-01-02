import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import type { TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import v from '#shared/test/remote-e2ee-vectors.json'
import { E2eeHandshake, type PublicHello } from '#shared/remote/e2ee.ts'
import type { ListData } from '#shared/remote/messaging.ts'
import { RemoteOwnerControl } from '../src/remote/access.ts'
import { RemoteIdentity } from '../src/remote/identity.ts'
import { bindRemoteVoice, OutboundRelay } from '../src/remote/relay.ts'
import { VoiceBridge, type VoiceBridgeOptions } from '../src/voice/bridge.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import { GeminiLiveClient } from '../src/voice/gemini-live.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'
import { Phone } from './remote-phone.ts'
import { afterTest } from './support.ts'

const p = v.pairing
export const HOST = p.host_device_id
export const PHONE = p.client_device_id

/** How long a test waits for something the other side must do. */
const WAIT_MS = 10_000

/** Until `look` finds something. */
export async function eventually<T>(look: () => T | undefined | false | null | '', what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    const found = look()
    if (found) return found
    assert.ok(Date.now() < deadline, `waited too long for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

export const FULL_GRANTS: readonly string[] = ['agents_read', 'approvals', 'chat', 'voice']

/** The protected storage of a Mac that is registered at this address and paired with the phone below. */
export const pairedVault = (apiBaseUrl: string, grants: readonly string[] = FULL_GRANTS): Buffer =>
  Buffer.from(
    JSON.stringify({
      version: 1,
      ed: p.host_ed25519.priv_hex,
      x: p.host_x25519.priv_hex,
      registration: { hostDeviceId: HOST, apiBaseUrl },
      pins: [{ deviceId: PHONE, ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants }],
      revoked: [],
      pending: [],
      disabled: false,
    }),
  )

/** One end of the paired identities, before any hello. */
export function handshake(role: 'client' | 'host', grants: readonly string[] = FULL_GRANTS): E2eeHandshake {
  const own = role === 'client' ? { id: PHONE, ed: p.client_ed25519, x: p.client_x25519 } : { id: HOST, ed: p.host_ed25519, x: p.host_x25519 }
  const peer = role === 'client' ? { id: HOST, ed: p.host_ed25519, x: p.host_x25519 } : { id: PHONE, ed: p.client_ed25519, x: p.client_x25519 }
  return new E2eeHandshake({
    role,
    deviceId: own.id,
    signingSeed: Buffer.from(own.ed.priv_hex, 'hex'),
    staticPrivate: Buffer.from(own.x.priv_hex, 'hex'),
    pin: { deviceId: peer.id, ed25519: peer.ed.pub_hex, x25519: peer.x.pub_hex, grants },
  })
}

/** The relay writes the sender where the frame named who it was for. */
function forwarded(data: Uint8Array, from: string): Buffer {
  const copy = Buffer.from(data)
  Buffer.from(from.replaceAll('-', ''), 'hex').copy(copy, 2)
  return copy
}

export type Hello = PublicHello & { from_device_id: string }
export type RemoteControl = { type: string; [field: string]: unknown }

/** One session of the phone's app, from its hello to its last frame. The app keeps its lists from one to the next. */
export class PhoneSession {
  readonly #relay: FakeRelay
  readonly #handshake: E2eeHandshake
  readonly #unread: RemoteControl[] = []
  #work: Promise<void> = Promise.resolve()
  #failure: unknown
  readonly lists: Phone
  /** The last hello that went out, so that a test can send it again. */
  hello!: Hello
  lease = ''
  /** Every control the Mac sent, in order. */
  readonly controls: RemoteControl[] = []
  /** Every frame of sound the Mac sent, in order. One without sound tells the phone to stop playing. */
  readonly sounds: { seq: number; pcm: Buffer }[] = []
  acks = 0
  /** Whether list frames are acknowledged as they arrive. */
  acknowledges = true

  constructor(relay: FakeRelay, lists = new Phone(), grants: readonly string[] = FULL_GRANTS) {
    this.#relay = relay
    this.#handshake = handshake('client', grants)
    this.lists = lists
    lists.connected()
  }

  async call(modes: readonly string[] = ['relay_audio']): Promise<this> {
    this.#send(await this.#handshake.initiatePQ(modes))
    return this
  }

  /** The next epoch of this session. */
  async rekey(): Promise<this> {
    this.lease = ''
    this.#send(await this.#handshake.initiateRekeyPQ())
    return this
  }

  #send(hello: PublicHello): void {
    this.hello = { ...hello, from_device_id: PHONE }
    this.#relay.route(hello.stream_id, this)
    this.#relay.toMac(JSON.stringify(this.hello))
  }

  /** Until the Mac granted it. */
  async live(): Promise<this> {
    await this.until(() => this.lease, 'the grant')
    return this
  }

  send(control: RemoteControl): void {
    this.#relay.toMac(forwarded(this.#handshake.cipher.sealControl({ lease_id: this.lease, ...control }), PHONE))
  }

  /** What the microphone heard, 16 kHz PCM16. Tells the number of the frame it went in. */
  speak(pcm: Uint8Array): number {
    this.#relay.toMac(forwarded(this.#handshake.cipher.seal(1, 0x14, pcm), PHONE))
    return Number(this.#handshake.cipher.last.seq)
  }

  get sessionId(): string {
    return this.hello.stream_id
  }

  /** Says which call this session is for. */
  async openCall(callId: string, heard?: { sessionId: string; seq: number }): Promise<RemoteControl> {
    this.send({ type: 'call_open', call_id: callId, ...(heard ? { heard: { session_id: heard.sessionId, epoch: 1, seq: heard.seq } } : {}) })
    return this.next('call_state', (state) => state.call_id === callId)
  }

  /** A heartbeat there and back: the Mac still knows this session. */
  async beat(): Promise<void> {
    const client_ts_ms = Date.now()
    this.send({ type: 'lease_heartbeat', client_ts_ms })
    await this.next('lease_heartbeat_ack', (ack) => ack.client_ts_ms === client_ts_ms)
  }

  follow(list: string, limit?: number): void {
    this.send({ type: 'list_open', ...this.lists.open(list, limit) })
  }

  /** Follows a list and waits for the Mac's first answer. */
  async opened(list: string, limit?: number): Promise<void> {
    this.follow(list, limit)
    await this.until(() => this.lists.answers(list) > 0, `an answer to opening ${list}`)
  }

  /** A frame or an answer to a hello, in the order they came. */
  take(data: Buffer | Record<string, unknown>): void {
    this.#work = this.#work.then(async () => {
      try {
        if (Buffer.isBuffer(data)) this.#open(data)
        else {
          await this.#handshake.acceptAckPQ({ ...data, from_device_id: HOST })
          this.acks++
        }
      } catch (error) {
        this.#failure ??= error
      }
    })
  }

  #open(data: Buffer): void {
    assert.ok(data.length <= 16_384, 'no frame is longer than the relay takes')
    const frame = this.#handshake.cipher.open(forwarded(data, HOST))
    if (frame.kind !== 2) {
      this.sounds.push({ seq: Number(frame.seq), pcm: frame.plaintext })
      return
    }
    const control = JSON.parse(frame.plaintext.toString()) as RemoteControl
    this.controls.push(control)
    this.#unread.push(control)
    if (control.type === 'voice_grant') this.lease = String(control.lease_id)
    if (control.type !== 'list_data') return
    this.lists.take(control as unknown as ListData)
    if (this.acknowledges) this.send({ type: 'list_ack', n: control.n })
  }

  /** The next control of this kind nobody has taken yet. Any other stays for whoever asks for it. */
  next(type: string, matches: (control: RemoteControl) => boolean = () => true): Promise<RemoteControl> {
    return this.until(() => {
      const at = this.#unread.findIndex((control) => control.type === type && matches(control))
      return at < 0 ? undefined : this.#unread.splice(at, 1)[0]
    }, `a ${type}`)
  }

  /** Until `look` finds something. Fails with whatever this session found wrong with a frame. */
  until<T>(look: () => T | undefined | false | null | '', what: string): Promise<T> {
    return eventually(() => {
      if (this.#failure) throw this.#failure
      return look()
    }, what)
  }
}

/** The relay server between the two: it takes the Mac's one socket and gives each phone session what is for it. */
export class FakeRelay {
  readonly origin: string
  readonly #sockets: WebSocketServer
  readonly #sessions = new Map<string, PhoneSession>()
  #mac: WebSocket | null = null

  private constructor(origin: string, sockets: WebSocketServer) {
    this.origin = origin
    this.#sockets = sockets
    sockets.on('connection', (mac) => {
      this.#mac = mac
      mac.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) return this.#sessions.get(sessionOf(data))?.take(Buffer.from(data))
        const message = JSON.parse(data.toString()) as Record<string, unknown>
        if (message.type === 'e2ee') this.#sessions.get(String(message.stream_id))?.take(message)
      })
      mac.send(JSON.stringify({ type: 'ready', role: 'host', device_id: HOST }))
    })
  }

  static async start(t: TestContext): Promise<FakeRelay> {
    const api = createServer((_request, response) => {
      const expires = new Date(Date.now() + 30_000).toISOString().slice(0, -1)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ role: 'host', target_host_device_id: null, ticket: 'ab'.repeat(32), expires_at: expires }))
    })
    const sockets = new WebSocketServer({ server: api })
    afterTest(t, () => {
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
      api.close()
    })
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
    const address = api.address()
    assert.ok(address && typeof address !== 'string')
    return new FakeRelay(`http://127.0.0.1:${address.port}`, sockets)
  }

  /** Until the Mac's socket is here and has been told so. */
  async connected(): Promise<void> {
    if (!this.#mac) await once(this.#sockets, 'connection', { signal: AbortSignal.timeout(WAIT_MS) })
    await this.settled()
  }

  route(sessionId: string, session: PhoneSession): void {
    this.#sessions.set(sessionId, session)
  }

  toMac(data: string | Buffer): void {
    assert.ok(this.#mac)
    this.#mac.send(data)
  }

  /** Until the Mac has read everything sent to it so far. */
  async settled(): Promise<void> {
    assert.ok(this.#mac)
    const pong = once(this.#mac, 'pong', { signal: AbortSignal.timeout(WAIT_MS) })
    this.#mac.ping()
    await pong
  }

  phone(lists?: Phone, grants: readonly string[] = FULL_GRANTS): PhoneSession {
    return new PhoneSession(this, lists, grants)
  }
}

function sessionOf(frame: Buffer): string {
  const hex = frame.toString('hex', 18, 34)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** The voice provider's socket. Opens when a test says so. */
export class FakeProvider extends EventEmitter {
  readonly readyState = 1
  readonly sent: string[] = []
  closed = false
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed = true
  }
}

const deny = async (): Promise<never> => {
  throw Error('The seat of the Mac itself must not be used')
}

/** The Mac's side of the relay over a seat a test makes up, without a host around it. */
export async function fixtureMac(
  t: TestContext,
  { seat = {}, grants = FULL_GRANTS, sessions, ...options }: Partial<Omit<VoiceBridgeOptions, 'seat'>> & {
    seat?: Partial<VoiceHostSeat>
    grants?: readonly string[]
    sessions?: Set<string> | import('../src/remote/relay.ts').SeenSessionsStore
  } = {},
) {
  const server = await FakeRelay.start(t)
  let vault = pairedVault(server.origin, grants)
  const identity = await RemoteIdentity.open({ home: '/fixture', protectedStore: { read: async () => vault, write: async (_home, data) => { vault = Buffer.from(data) } } })
  const remoteSeat: VoiceHostSeat = {
    dataRoot: () => '/fixture',
    listHobkins: async () => [],
    listRuns: () => [],
    readHobkin: deny,
    startHobkin: deny,
    sayHobkin: deny,
    endHobkin: deny,
    sayRun: deny,
    stopRun: deny,
    openScreen: () => assert.fail('No screen opens from the phone'),
    ...seat,
  }
  /** The upstream voice connections the Mac opened, oldest first. */
  const providers: FakeProvider[] = []
  const bridge = new VoiceBridge({
    seat: remoteSeat,
    remoteSeat,
    keys: new GeminiKeyStore({ env: {}, readStoredOpRef: () => null, readStoredKey: () => 'fixture-key' }),
    mintFetch: async () => Response.json({ name: 'auth_tokens/fixture' }),
    createLiveClient: (live) =>
      new GeminiLiveClient({
        ...live,
        createSocket: () => {
          const provider = new FakeProvider()
          providers.push(provider)
          return provider
        },
      }),
    ...options,
  })
  afterTest(t, () => bridge.close())
  const relay = new OutboundRelay({ origin: server.origin, deviceId: HOST, sign: identity.sign })
  afterTest(t, () => relay.close())
  const owner = new RemoteOwnerControl({
    identity,
    leases: bridge.leases,
    isCurrentHome: () => true,
    invalidateSession: (id) => endSession(id),
    onRegistered: () => assert.fail('Already registered'),
    onKill: () => relay.close(),
    relayState: () => (relay.ready ? 'online' : 'offline'),
  })
  const endSession = bindRemoteVoice(relay, owner, bridge, () => 'fixture-home-epoch', undefined, undefined, sessions)
  await relay.start()
  await server.connected()
  return { server, bridge, owner, relay, providers, phone: (lists?: Phone) => server.phone(lists, grants) }
}
