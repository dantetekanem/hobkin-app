import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  isVoiceName,
  isVoiceThinkingLevel,
  sanitizeVoicePersonality,
  VOICE_NAME_DEFAULT,
  VOICE_THINKING_DEFAULT,
  type VoiceConfigChange,
  type VoiceConfigView,
  type VoiceKeySource,
  type VoiceName,
  type VoiceThinkingLevel,
} from '#shared/protocol/voice.ts'

/** Host-local only. Never accepted from or returned to the settings RPC. */
export interface StoredVoiceProxyConfig {
  wsUrl?: string
  model?: string
  tokenEnv?: string
  tokenCommand?: string[]
  headers?: Record<string, string>
}

function readProxy(raw: unknown): StoredVoiceProxyConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const values = raw as Record<string, unknown>
  const proxy: StoredVoiceProxyConfig = {}
  for (const key of ['wsUrl', 'model', 'tokenEnv'] as const) {
    const value = values[key]
    if (typeof value === 'string' && value.trim()) proxy[key] = value.trim()
  }
  if (Array.isArray(values.tokenCommand) && values.tokenCommand.length && values.tokenCommand.every((arg) => typeof arg === 'string' && arg.trim())) {
    proxy.tokenCommand = values.tokenCommand
  }
  if (values.headers && typeof values.headers === 'object' && !Array.isArray(values.headers)) {
    proxy.headers = Object.fromEntries(Object.entries(values.headers).filter((entry) => typeof entry[1] === 'string'))
  }
  return proxy
}

export interface StoredVoiceConfig {
  /** Undefined until the user explicitly toggles Voice Mode in Settings. */
  enabled?: boolean
  /** Undefined defaults to true; false disables local session transcript recording. */
  saveTranscripts?: boolean
  voice: VoiceName
  thinking: VoiceThinkingLevel
  personality?: string
  apiKey?: string
  opRef?: string
  proxy?: StoredVoiceProxyConfig
}

function keyHintOf(apiKey: string | undefined): string | null {
  const trimmed = apiKey?.trim()
  if (!trimmed || trimmed.length < 8) return null
  return `…${trimmed.slice(-4)}`
}

/**
 * Owner-only (`0600`) host persistence for Voice Mode settings in `<dataRoot>/voice.json`.
 * Never echoes stored API keys back to the UI—only masked hints and source metadata.
 */
export class VoiceSettingsFile {
  private readonly rootOf: () => string

  constructor(root: string | (() => string)) {
    this.rootOf = typeof root === 'function' ? root : () => root
  }

  get path(): string {
    return join(this.rootOf(), 'voice.json')
  }

  readRaw(): StoredVoiceConfig {
    const file = this.path
    if (!existsSync(file)) {
      return { voice: VOICE_NAME_DEFAULT, thinking: VOICE_THINKING_DEFAULT }
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      const apiKey = typeof parsed.apiKey === 'string' && parsed.apiKey.trim() ? parsed.apiKey.trim() : undefined
      const opRef = typeof parsed.opRef === 'string' && parsed.opRef.trim() ? parsed.opRef.trim() : undefined
      const personality = sanitizeVoicePersonality(parsed.personality) || undefined
      const proxy = readProxy(parsed.proxy)
      return {
        ...(typeof parsed.enabled === 'boolean' ? { enabled: parsed.enabled } : {}),
        ...(typeof parsed.saveTranscripts === 'boolean' ? { saveTranscripts: parsed.saveTranscripts } : {}),
        voice: isVoiceName(parsed.voice) ? parsed.voice : VOICE_NAME_DEFAULT,
        thinking: isVoiceThinkingLevel(parsed.thinking) ? parsed.thinking : VOICE_THINKING_DEFAULT,
        ...(personality ? { personality } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(opRef ? { opRef } : {}),
        ...(proxy ? { proxy } : {}),
      }
    } catch {
      return { voice: VOICE_NAME_DEFAULT, thinking: VOICE_THINKING_DEFAULT }
    }
  }

  viewOf(raw: StoredVoiceConfig, detectedSource: VoiceKeySource | null): VoiceConfigView {
    // Default ON if the user already has a key configured (e.g. ~/.zshrc or env), OFF on a brand-new setup until enabled.
    const enabled = raw.enabled ?? detectedSource !== null
    return {
      enabled,
      saveTranscripts: raw.saveTranscripts ?? true,
      voice: raw.voice,
      thinking: raw.thinking,
      personality: raw.personality ?? '',
      hasStoredKey: Boolean(raw.apiKey),
      keyHint: keyHintOf(raw.apiKey),
      detectedSource,
      opRef: raw.opRef ?? '',
    }
  }

  readView(detectedSource: VoiceKeySource | null): VoiceConfigView {
    return this.viewOf(this.readRaw(), detectedSource)
  }

  readViewWithSource(detectSource: (raw: StoredVoiceConfig) => VoiceKeySource | null): VoiceConfigView {
    const raw = this.readRaw()
    return this.viewOf(raw, detectSource(raw))
  }

  save(change: VoiceConfigChange, detectSource: (raw?: StoredVoiceConfig) => VoiceKeySource | null): VoiceConfigView {
    const current = this.readRaw()
    const next: StoredVoiceConfig = { ...current }

    if (typeof change.enabled === 'boolean') next.enabled = change.enabled
    if (typeof change.saveTranscripts === 'boolean') next.saveTranscripts = change.saveTranscripts
    if (isVoiceName(change.voice)) next.voice = change.voice
    if (isVoiceThinkingLevel(change.thinking)) next.thinking = change.thinking
    if (typeof change.personality === 'string') {
      const sanitized = sanitizeVoicePersonality(change.personality)
      if (sanitized) next.personality = sanitized
      else delete next.personality
    }

    if (change.apiKey === null) {
      delete next.apiKey
    } else if (typeof change.apiKey === 'string') {
      const trimmed = change.apiKey.trim()
      if (trimmed) {
        next.apiKey = trimmed
        // Auto-enable when the user saves an API key for the first time unless explicitly disabled.
        if (next.enabled === undefined) next.enabled = true
      } else {
        delete next.apiKey
      }
    }

    if (typeof change.opRef === 'string') {
      const trimmed = change.opRef.trim()
      if (trimmed) next.opRef = trimmed
      else delete next.opRef
    }

    const file = this.path
    mkdirSync(dirname(file), { recursive: true })
    const temp = `${file}.tmp.${process.pid}`
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    try {
      chmodSync(temp, 0o600)
    } catch {
      // Ignore chmod errors on platforms that do not enforce POSIX modes.
    }
    renameSync(temp, file)

    return this.viewOf(next, detectSource(next))
  }
}
