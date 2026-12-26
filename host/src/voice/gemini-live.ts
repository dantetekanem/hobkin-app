import { WebSocket, type RawData } from 'ws'
import { shortVoiceModelName, VOICE_INPUT_RATE, voicePresetOf, type VoiceName } from '#shared/protocol/voice.ts'
import { redactSecret } from './credentials.ts'
import type { GeminiFunctionDeclaration } from './tools.ts'

export const GEMINI_LIVE_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'

/**
 * Google AI `v1beta` accepts `proactivity: { proactiveAudio: true }` on Gemini 4, 3.8, and 2.5 Live models
 * so the model can stay silent when the user is talking to someone else. Skip it for 3.1 Flash Live (unsupported)
 * and bearer/proxy endpoints (where Gemini 4/3.8 already keep proactive audio on without custom setup fields).
 */
export function supportsProactiveAudioSetup(model: string, authMode?: 'query' | 'bearer'): boolean {
  if (authMode === 'bearer') return false
  const short = shortVoiceModelName(model).toLowerCase()
  if (short.includes('3.1-flash-live')) return false
  return true
}

export interface GeminiToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface GeminiLiveCallbacks {
  onSessionResumptionUpdate?: (update: { handle?: string; resumable: boolean }) => void
  onGoAway?: (timeLeft?: string) => void
  onSetupComplete: () => void
  onAudio: (pcm24k: Buffer) => void
  onInputTranscript: (text: string, finished?: boolean) => void
  onOutputTranscript: (text: string) => void
  onInterrupted: () => void
  onTurnComplete: () => void
  onToolCalls: (calls: readonly GeminiToolCall[]) => void
  onToolCallCancelled: (ids: readonly string[]) => void
  onError: (message: string) => void
  onClose: (code: number, reason: string) => void
}

export interface GeminiLiveSocketLike {
  ping?: (data?: unknown) => void
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  on(event: 'open', listener: () => void): unknown
  on(event: 'message', listener: (data: RawData) => void): unknown
  on(event: 'pong', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
}

export interface GeminiLiveOptions {
  apiKey: string
  model: string
  voice: VoiceName
  systemInstruction: string
  tools: readonly GeminiFunctionDeclaration[]
  callbacks: GeminiLiveCallbacks
  wsUrl?: string
  authMode?: 'query' | 'bearer'
  headers?: Record<string, string>
  resumptionHandle?: string | null
  keepaliveIntervalMs?: number
  enableContextCompression?: boolean
  enableSessionResumption?: boolean
  proactiveAudio?: boolean
  /** The user is done talking after this much silence. */
  silenceMs?: number
  createSocket?: (url: string, options?: { headers?: Record<string, string> }) => GeminiLiveSocketLike
  connectTimeoutMs?: number
}

interface GeminiServerPayload {
  setupComplete?: Record<string, unknown>
  serverContent?: {
    interrupted?: boolean
    turnComplete?: boolean
    generationComplete?: boolean
    inputTranscription?: { text?: string; finished?: boolean }
    outputTranscription?: { text?: string }
    modelTurn?: {
      parts?: Array<{
        text?: string
        inlineData?: { mimeType?: string; data?: string }
      }>
    }
  }
  toolCall?: {
    functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>
  }
  toolCallCancellation?: {
    ids?: string[]
  }
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean }
  goAway?: { timeLeft?: string }
  error?: { message?: string }
}

const WS_OPEN = 1
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_SILENCE_MS = 800

/**
 * Stateful WebSocket client for Google's Gemini Live API (`BidiGenerateContent`).
 * Handles setup handshake, PCM16 audio streaming, pause stream-end signals,
 * transcriptions, barge-in interruptions, and function calling.
 */
export class GeminiLiveClient {
  private readonly socket: GeminiLiveSocketLike
  private readonly apiKey: string
  private readonly callbacks: GeminiLiveCallbacks
  private setupComplete = false
  private closed = false
  private readonly keepaliveIntervalMs: number
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private awaitingPong = false

  constructor(options: GeminiLiveOptions) {
    this.apiKey = options.apiKey
    this.callbacks = options.callbacks
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? 25_000
    const baseUrl = options.wsUrl ?? GEMINI_LIVE_WS_BASE
    const bearer = options.authMode === 'bearer'
    const url = bearer ? baseUrl : `${baseUrl}?key=${encodeURIComponent(options.apiKey)}`
    const headers = { ...options.headers }
    if (bearer) {
      for (const key of Object.keys(headers)) if (key.toLowerCase() === 'authorization') delete headers[key]
      headers.Authorization = `Bearer ${options.apiKey}`
    }
    const create: NonNullable<GeminiLiveOptions['createSocket']> = options.createSocket ?? ((target, opts) => new WebSocket(target, opts))
    try {
      this.socket = create(url, Object.keys(headers).length ? { headers } : undefined)
    } catch {
      // The WebSocket constructor may quote a private URL or header in its exception.
      throw new Error('Could not open the configured voice WebSocket.')
    }

    const timeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    this.connectTimer = setTimeout(() => {
      if (!this.setupComplete && !this.closed) {
        this.callbacks.onError('Gemini Live timed out while opening the voice session.')
        this.close(4000, 'Setup timeout')
      }
    }, timeoutMs)
    this.connectTimer.unref?.()

    this.socket.on('open', () => {
      if (this.closed) return
      const modelPath = options.model.startsWith('models/') || options.model.startsWith('projects/') || options.model.includes('/models/')
        ? options.model : `models/${options.model}`
      const preset = voicePresetOf(options.voice)
      const includeProactivity = options.proactiveAudio !== false && supportsProactiveAudioSetup(modelPath, options.authMode)
      // Note: omit thinkingConfig on gemini-4-live — passing thinkingLevel >= LOW causes Google's
      // Live server to suppress toolCall delivery. Deeper work is delegated directly to Hobkin chat/agents.
      this.sendJson({
        setup: {
          model: modelPath,
          ...(options.enableContextCompression !== false ? { contextWindowCompression: { slidingWindow: {} } } : {}),
          ...(options.enableSessionResumption !== false ? { sessionResumption: options.resumptionHandle ? { handle: options.resumptionHandle } : {} } : {}),
          ...(includeProactivity ? { proactivity: { proactiveAudio: true } } : {}),
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: preset.geminiVoice,
                },
              },
            },
          },
          realtimeInputConfig: {
            automaticActivityDetection: {
              disabled: false,
              startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
              endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
              prefixPaddingMs: 180,
              silenceDurationMs: options.silenceMs ?? DEFAULT_SILENCE_MS,
            },
            activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
          },
          systemInstruction: {
            parts: [{ text: options.systemInstruction }],
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          ...(options.tools.length > 0 ? { tools: [{ functionDeclarations: options.tools }] } : {}),
        },
      })
    })

    this.socket.on('message', (data) => {
      if (this.closed) return
      this.awaitingPong = false
      this.handleMessage(data)
    })

    this.socket.on('pong', () => {
      this.awaitingPong = false
    })

    this.socket.on('error', (error) => {
      if (this.closed) return
      this.clearTimers()
      this.callbacks.onError(redactSecret(error.message || 'Gemini Live connection error.', this.apiKey))
    })

    this.socket.on('close', (code, reasonBuf) => {
      if (this.closed) return
      this.closed = true
      this.clearTimers()
      const reason = redactSecret(reasonBuf ? reasonBuf.toString('utf8') : '', this.apiKey)
      this.callbacks.onClose(code, reason)
    })
  }

  get isReady(): boolean {
    return this.setupComplete && !this.closed && this.socket.readyState === WS_OPEN
  }

  sendAudioPcm16(pcm16: Buffer | Uint8Array): void {
    if (!this.isReady || pcm16.byteLength === 0) return
    const data = Buffer.isBuffer(pcm16) ? pcm16.toString('base64') : Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString('base64')
    this.sendJson({
      realtimeInput: {
        audio: {
          mimeType: `audio/pcm;rate=${VOICE_INPUT_RATE}`,
          data,
        },
      },
    })
  }

  sendAudioStreamEnd(): void {
    if (!this.isReady) return
    this.sendJson({
      realtimeInput: {
        audioStreamEnd: true,
      },
    })
  }

  /** Signals Gemini Live to cancel any in-flight model generation without prompting a new turn. */
  sendTurnCancel(): void {
    if (!this.isReady) return
    this.sendJson({
      clientContent: {
        turnComplete: false,
      },
    })
  }

  sendUserText(text: string): void {
    if (!this.isReady || !text.trim()) return
    this.sendJson({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
        turnComplete: true,
      },
    })
  }

  /** Injects passive screen/step context into the live session without prompting the model to speak. */
  sendContextNote(text: string): void {
    if (!this.isReady || !text.trim()) return
    this.sendJson({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
        turnComplete: false,
      },
    })
  }

  sendToolResponses(responses: ReadonlyArray<{ id: string; name: string; response: Record<string, unknown> }>): void {
    if (!this.isReady || responses.length === 0) return
    this.sendJson({
      toolResponse: {
        functionResponses: responses.map(({ id, name, response }) => ({ id, name, response })),
      },
    })
  }

  close(code = 1000, reason = 'Voice mode closed'): void {
    if (this.closed) return
    this.closed = true
    this.clearTimers()
    try {
      this.socket.close(code, redactSecret(reason, this.apiKey))
    } catch {
      // Socket already closing or closed.
    }
  }

  private clearTimers(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.closed || this.socket.readyState !== WS_OPEN) return
    try {
      this.socket.send(JSON.stringify(payload))
    } catch (error) {
      this.callbacks.onError(redactSecret(error instanceof Error ? error.message : String(error), this.apiKey))
    }
  }

  private handleMessage(raw: RawData): void {
    const text =
      typeof raw === 'string'
        ? raw
        : Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Array.isArray(raw)
            ? Buffer.concat(raw).toString('utf8')
            : Buffer.from(raw).toString('utf8')

    let payload: GeminiServerPayload
    try {
      payload = JSON.parse(text) as GeminiServerPayload
    } catch {
      return
    }

    if (!payload || typeof payload !== 'object') return

    if (payload.sessionResumptionUpdate) {
      const { newHandle, resumable } = payload.sessionResumptionUpdate
      this.callbacks.onSessionResumptionUpdate?.({ ...(newHandle ? { handle: newHandle } : {}), resumable: resumable === true })
    }
    if (payload.goAway) this.callbacks.onGoAway?.(payload.goAway.timeLeft)
    if (this.closed) return

    if (payload.error?.message) {
      this.clearTimers()
      this.callbacks.onError(redactSecret(payload.error.message, this.apiKey))
      return
    }

    if (payload.setupComplete !== undefined) {
      this.setupComplete = true
      this.awaitingPong = false
      this.clearTimers()
      if (this.keepaliveIntervalMs > 0 && this.socket.ping) {
        this.keepaliveTimer = setInterval(() => {
          if (!this.isReady) return
          if (this.awaitingPong) {
            this.clearTimers()
            this.callbacks.onError('Gemini Live connection timed out waiting for keepalive.')
            this.close(4001, 'Keepalive timeout')
            return
          }
          try {
            this.awaitingPong = true
            this.socket.ping?.()
          } catch {
            // The socket may already be closing.
          }
        }, this.keepaliveIntervalMs)
        this.keepaliveTimer.unref?.()
      }
      this.callbacks.onSetupComplete()
      return
    }

    if (payload.toolCallCancellation?.ids?.length) {
      this.callbacks.onToolCallCancelled(payload.toolCallCancellation.ids)
    }

    if (payload.toolCall?.functionCalls?.length) {
      const calls: GeminiToolCall[] = []
      for (const call of payload.toolCall.functionCalls) {
        if (call.id && call.name) {
          calls.push({ id: call.id, name: call.name, args: call.args ?? {} })
        }
      }
      if (calls.length > 0) this.callbacks.onToolCalls(calls)
    }

    const content = payload.serverContent
    if (!content) return

    if (content.interrupted) {
      this.callbacks.onInterrupted()
    }

    const input = content.inputTranscription
    if (input?.text || input?.finished === true) {
      this.callbacks.onInputTranscript(input.text ?? '', input.finished)
    }

    if (content.outputTranscription?.text) {
      this.callbacks.onOutputTranscript(content.outputTranscription.text)
    }

    if (content.modelTurn?.parts?.length) {
      for (const part of content.modelTurn.parts) {
        const mime = part.inlineData?.mimeType?.toLowerCase() ?? ''
        const data = part.inlineData?.data
        if (data && mime.startsWith('audio/pcm')) {
          this.callbacks.onAudio(Buffer.from(data, 'base64'))
        }
      }
    }

    if (content.turnComplete) {
      this.callbacks.onTurnComplete()
    }
  }
}
