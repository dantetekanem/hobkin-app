import { randomUUID } from 'node:crypto'
import { SessionChannel, type SessionOptions } from './runtime.ts'
import type { RemoteMode } from './leases.ts'
import type { RemoteAgentRow } from './principal.ts'
import type { FrameId } from '#shared/remote/calls.ts'

export function selectVoiceMode(
  offered: readonly string[],
  available: { kind: string; constrainedMint: boolean; preferRelay?: boolean },
): RemoteMode {
  if (
    available.kind === 'direct_google' && available.constrainedMint && !available.preferRelay &&
    offered.includes('gemini_ephemeral')
  ) return 'gemini_ephemeral'
  if (offered.includes('relay_audio')) return 'relay_audio'
  throw Error('No compatible voice mode')
}
interface Codecs {
  pcm16: boolean
  aacEldEncoder: boolean
  aacEldDecoder: boolean
}
export function negotiateAudioCodec(host: Codecs, phone: Codecs) {
  if (!host.pcm16 || !phone.pcm16) throw Error('PCM16 baseline required')
  return host.aacEldEncoder && host.aacEldDecoder && phone.aacEldEncoder && phone.aacEldDecoder ? 'aac_eld' : 'pcm16'
}
interface AudioUpstream {
  readonly isReady: boolean
  /** The phone said that its call is over, so what its microphone still sends is for nobody. */
  readonly isDeaf?: boolean
  wake?: () => void
  /** Takes a piece of the microphone's sound, with the frame it came in. */
  sendAudioPcm16: (pcm: Uint8Array, frame: FrameId) => void
  interrupt: () => void
  close: () => void
}
interface AudioOptions extends SessionOptions {
  codec: 'pcm16' | 'aac_eld'
  maxBufferedBytes?: number
  provider: { wsUrl?: string; headers?: Record<string, string> }
  connectUpstream: (provider: AudioOptions['provider']) => AudioUpstream
  nativeAac?: { encode: (pcm: Uint8Array) => Uint8Array; decode: (aac: Uint8Array) => Uint8Array }
}
/** What the microphone said while the voice service opens: sixteen seconds of 16 kHz PCM16, the first words of a slow start. */
const MOST_BUFFERED = 512 * 1024

export class RelayAudioSession {
  #o: AudioOptions
  #channel: SessionChannel
  #up: AudioUpstream | null = null
  #buffer: { pcm: Buffer; frame: FrameId }[] = []
  #bytes = 0
  #limit: number
  #lastAgentsJson: string | null = null
  constructor(o: AudioOptions) {
    if (o.lease.mode !== 'relay_audio' || (o.codec === 'aac_eld' && !o.nativeAac)) {
      throw Error('Invalid audio negotiation')
    }
    this.#o = o
    this.#channel = new SessionChannel(o)
    this.#limit = Math.min(MOST_BUFFERED, Math.max(0, o.maxBufferedBytes ?? MOST_BUFFERED))
    o.lease.principal.signal.addEventListener('abort', () => {
      this.#clear()
      this.#lastAgentsJson = null
      this.#up?.close()
      this.#up = null
    }, { once: true })
  }
  get bufferedBytes() {
    return this.#bytes
  }
  /** When the lease runs out unless the phone is heard again. */
  get until() {
    return this.#channel.until
  }
  send(message: Record<string, unknown>) {
    this.#channel.send({ ...message, lease_id: this.#o.lease.id })
  }
  #clear() {
    this.#buffer.length = 0
    this.#bytes = 0
  }
  /** The call is over, and with it what the voice service has not heard yet. */
  forgetSpeech() {
    this.#clear()
  }
  async start() {
    this.#channel.check()
    if (this.#up) throw Error('Audio already started')
    this.#up = this.#o.connectUpstream(this.#o.provider)
    this.#channel.grant({ audio_codec: this.#o.codec, audio_rate_in: 16000, audio_rate_out: 24000 })
  }
  sendAgentsSnapshot(agents: readonly RemoteAgentRow[]) {
    this.#channel.check()
    if (!this.#up || !this.#o.lease.principal.grants.includes('agents_read')) return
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
  sendCompanionUpdate(text: string) {
    this.#channel.check()
    if (!this.#up) return
    const trimmed = text.trim()
    if (!trimmed) return
    const bounded = trimmed.slice(0, 1024)
    this.#channel.send({
      type: 'companion_update',
      lease_id: this.#o.lease.id,
      update_id: randomUUID(),
      text: bounded,
    })
  }
  async receiveBinary(data: Uint8Array) {
    this.#channel.check()
    const up = this.#up
    if (!up) throw Error('Audio not started')
    const f = this.#o.cipher.open(data)
    if (f.kind === 2) {
      const m = this.#channel.control(f.plaintext)
      if (!m) return
      if (!this.#o.handleControl) throw Error('Unsupported control')
      return this.#o.handleControl(m)
    }
    if ((f.flags & ~2) !== (this.#o.codec === 'pcm16' ? 0x14 : 0x18)) throw Error('Unexpected audio format')
    if (f.flags & 2) {
      this.#clear()
      up.interrupt()
      return
    }
    const pcm = this.#o.codec === 'aac_eld' ? this.#o.nativeAac!.decode(f.plaintext) : f.plaintext
    if (pcm.length % 2 !== 0) throw Error('Invalid PCM16')
    if (!pcm.length || up.isDeaf) return
    const frame = this.#o.cipher.opened
    if (up.isReady) {
      this.upstreamReady()
      up.sendAudioPcm16(pcm, frame)
      return
    }
    up.wake?.()
    if (pcm.length > this.#limit) return
    while (this.#buffer.length && this.#bytes + pcm.length > this.#limit) this.#bytes -= this.#buffer.shift()!.pcm.length
    this.#buffer.push({ pcm: Buffer.from(pcm), frame })
    this.#bytes += pcm.length
  }
  upstreamReady() {
    this.#channel.check()
    const up = this.#up
    if (!up?.isReady) return
    const buffered = this.#buffer
    this.#buffer = []
    this.#bytes = 0
    for (const { pcm, frame } of buffered) {
      this.#channel.check()
      up.sendAudioPcm16(pcm, frame)
    }
  }
  upstreamInterrupt() {
    if (!this.#o.leases.isCurrent(this.#o.lease)) return
    this.#channel.check()
    this.#clear()
    this.#o.sendBinary(this.#o.cipher.seal(1, this.#o.codec === 'pcm16' ? 0x27 : 0x2b, Buffer.alloc(0)))
  }
  /** Sends a piece of Hobkin's voice that fits one frame, and names the frame. Throws when the session is over. */
  play(pcm: Uint8Array): FrameId {
    this.#channel.check()
    this.upstreamAudio(pcm)
    return this.#o.cipher.last
  }
  upstreamAudio(pcm: Uint8Array) {
    if (!this.#o.leases.isCurrent(this.#o.lease) || !this.#up || pcm.length % 2) return
    for (let i = 0; i < pcm.length; i += 8192) {
      this.#channel.check()
      const chunk = pcm.subarray(i, i + 8192),
        data = this.#o.codec === 'aac_eld' ? this.#o.nativeAac!.encode(chunk) : chunk
      this.#o.sendBinary(this.#o.cipher.seal(1, this.#o.codec === 'pcm16' ? 0x25 : 0x29, data))
    }
  }
}
