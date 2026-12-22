import { randomUUID } from 'node:crypto'
import type { RemoteVoicePrincipal } from './leases.ts'
import { projectCompanionUpdate, type RemoteAgentRow } from './principal.ts'
import { objectValue, SessionChannel, type SessionOptions, tierOne } from './runtime.ts'

const ORIGIN = 'https://generativelanguage.googleapis.com'
const CONSTRAINED_WS =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained'
export class ConstrainedMintUnavailable extends Error {}
interface DirectOptions extends SessionOptions {
  key: string
  fetch?: (request: Request) => Promise<Response>
  setup: {
    model: string
    voice: string
    systemInstruction: string
    tools: readonly { name: string; description: string; parameters: object }[]
  }
  executeTool: (
    p: RemoteVoicePrincipal,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<Record<string, unknown>>
}
/** A provider session may outlive its ticket. Its tools never outlive the Mac lease. */
export class DirectVoiceSession {
  #o: DirectOptions
  #channel: SessionChannel
  #started = false
  #granted = false
  #used = new Set<string>()
  #running = new Map<string, AbortController>()
  #updates: string[] = []
  #quietSince: number | null = null
  #lastAgentsJson: string | null = null
  constructor(o: DirectOptions) {
    if (o.lease.mode !== 'gemini_ephemeral') throw Error('Wrong lease mode')
    this.#o = { ...o, setup: structuredClone(o.setup) }
    this.#channel = new SessionChannel({
      ...o,
      observeHeartbeat: (m) => {
        this.observeTurn({ userSpeaking: m.user_speaking !== false, busy: m.turn_busy !== false })
        void this.flushUpdates().catch(() => this.#channel.end())
      },
    })
    o.lease.principal.signal.addEventListener('abort', () => {
      for (const c of this.#running.values()) c.abort()
      this.#running.clear()
      this.#used.clear()
      this.#updates = []
      this.#lastAgentsJson = null
    }, { once: true })
  }
  async start() {
    this.#channel.check()
    if (this.#started) throw Error('Voice already started')
    this.#started = true
    const { setup, key } = this.#o, now = this.#channel.now()
    if (
      !key || !setup.model || !setup.voice || !setup.systemInstruction ||
      setup.tools.some((t) => !this.#allowedName(t.name))
    ) throw Error('Unrestricted or unavailable voice setup')
    const body = {
      uses: 1,
      expireTime: new Date(now + 30 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
      liveConnectConstraints: {
        model: setup.model,
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: setup.voice } } },
          tools: [{ functionDeclarations: setup.tools }],
          systemInstruction: { parts: [{ text: setup.systemInstruction }] },
        },
      },
    }
    const response = await (this.#o.fetch ?? fetch)(
      new Request(`${ORIGIN}/v1beta/auth_tokens`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.any([this.#o.lease.principal.signal, AbortSignal.timeout(10_000)]),
      }),
    ).catch(() => {
      this.#channel.check()
      throw new ConstrainedMintUnavailable('Constrained mint unavailable')
    })
    if (!response.ok) throw new ConstrainedMintUnavailable('Constrained mint unavailable')
    const token: unknown = await response.json()
    this.#channel.check()
    if (
      !objectValue(token) || typeof token.name !== 'string' ||
      !/^auth_tokens\/[A-Za-z0-9_.~:/+=-]{1,4096}$/.test(token.name) || token.name === key
    ) throw Error('Invalid constrained token')
    this.#channel.grant({ auth_token: token.name, ws_url: CONSTRAINED_WS, model: setup.model, voice: setup.voice })
    this.#granted = true
  }
  #allowedName(name: string) {
    return Object.hasOwn(tierOne, name)
      ? this.#o.lease.principal.grants.includes(tierOne[name]!)
      : this.#o.lease.principal.grants.includes('approvals') &&
        ['answer_action_item', 'send_main_chat', 'start_scoped_agent'].includes(name)
  }
  observeTurn(s: { userSpeaking: boolean; busy: boolean }) {
    if (s.userSpeaking || s.busy) this.#quietSince = null
    else this.#quietSince ??= this.#channel.now()
  }
  queueUpdate(raw: Record<string, unknown>) {
    this.#channel.check()
    const safe = projectCompanionUpdate(this.#o.lease.principal, raw)
    if (safe) {
      if (this.#updates.length >= 8) this.#updates.shift()
      this.#updates.push(JSON.stringify(safe).slice(0, 4096))
    }
  }
  sendAgentsSnapshot(agents: readonly RemoteAgentRow[]) {
    this.#channel.check()
    if (!this.#granted || !this.#o.lease.principal.grants.includes('agents_read')) return
    const fitted: RemoteAgentRow[] = []
    let bytes = 128
    for (const row of agents.slice(0, 32)) {
      const itemBytes = Buffer.byteLength(JSON.stringify(row)) + 2
      if (bytes + itemBytes > 12_000) break
      fitted.push(row)
      bytes += itemBytes
    }
    const serialized = JSON.stringify(fitted)
    if (serialized === this.#lastAgentsJson) return
    this.#lastAgentsJson = serialized
    this.#channel.send({ type: 'agents_snapshot', lease_id: this.#o.lease.id, agents: fitted })
  }
  async flushUpdates() {
    this.#channel.check()
    if (
      !this.#granted || this.#quietSince === null || this.#channel.now() - this.#quietSince < 2500 || this.#running.size
    ) return
    for (const text of this.#updates.splice(0)) {
      this.#channel.send({ type: 'companion_update', lease_id: this.#o.lease.id, update_id: randomUUID(), text })
    }
  }
  async receiveBinary(data: Uint8Array) {
    this.#channel.check()
    if (!this.#granted) throw Error('Voice not granted')
    const f = this.#o.cipher.open(data)
    if (f.kind !== 2) throw Error('Unexpected media in direct mode')
    const m = this.#channel.control(f.plaintext)
    if (!m) return
    if (m.type === 'tool_cancel' && Array.isArray(m.call_ids)) {
      for (const id of m.call_ids) if (typeof id === 'string') this.#running.get(id)?.abort()
      return
    }
    if (m.type !== 'tool_call') {
      if (!this.#o.handleControl) throw Error('Unexpected control')
      return this.#o.handleControl(m)
    }
    const { call_id: id, name, args } = m
    if (typeof id !== 'string' || typeof name !== 'string' || !objectValue(args)) throw Error('Invalid call')
    const reply = (status: string, result?: Record<string, unknown>) =>
      this.#channel.send({
        type: 'tool_result',
        lease_id: this.#o.lease.id,
        call_id: id,
        status,
        ...(result ? { result } : {}),
      })
    if (this.#used.has(id)) {
      reply('denied')
      return
    }
    if (this.#used.size >= 4096) {
      this.#channel.end()
      throw Error('Call limit exceeded')
    }
    this.#used.add(id)
    if (this.#running.size >= 8 || !this.#allowedName(name) || !this.#o.setup.tools.some((t) => t.name === name)) {
      reply('denied')
      return
    }
    const c = new AbortController()
    this.#running.set(id, c)
    try {
      const result = await this.#o.executeTool(this.#o.lease.principal, name, args, c.signal)
      if (!c.signal.aborted) reply(result.approval_required === true ? 'approval_required' : 'ok', result)
    } catch {
      if (!c.signal.aborted && this.#o.leases.isCurrent(this.#o.lease)) reply('error')
    } finally {
      this.#running.delete(id)
    }
  }
}
