import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import {
  DEFAULT_DEBATE_CONFIG,
  mergeDebateConfig,
  normalizeDebateConfig,
  presetConfig,
  type DebateConfig,
  type UpdateSettingsArgs,
} from './debate-config.ts'

/** Saved Conference Room defaults on disk (mode 0o600, atomic rename). Without a path, lives in memory. */
export class ConferenceSettingsStore {
  readonly #path?: string
  #config: DebateConfig = { ...DEFAULT_DEBATE_CONFIG }

  constructor(path?: string) {
    this.#path = path
    if (!path) return
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Not a settings object')
      this.#config = normalizeDebateConfig(parsed, DEFAULT_DEBATE_CONFIG)
    } catch {
      // A damaged settings file must never keep the user out of Conference Room.
      try { renameSync(path, `${path}.unreadable`) } catch { /* ignore */ }
    }
  }

  #write(config: DebateConfig) {
    if (!this.#path) return
    const next = `${this.#path}.${crypto.randomUUID()}.tmp`
    writeFileSync(next, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' })
    renameSync(next, this.#path)
  }

  get(): DebateConfig {
    return { ...this.#config }
  }

  update(args: UpdateSettingsArgs): DebateConfig {
    let next: DebateConfig
    if (args.reset) {
      next = { ...DEFAULT_DEBATE_CONFIG }
    } else if (args.preset) {
      next = mergeDebateConfig(presetConfig(args.preset, this.#config.steeringNote), args.debate)
    } else {
      next = mergeDebateConfig(this.#config, args.debate)
    }
    this.#write(next)
    this.#config = next
    return this.get()
  }
}
