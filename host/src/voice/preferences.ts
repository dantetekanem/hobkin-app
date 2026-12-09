import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { VOICE_NAMES, VOICE_NAME_DEFAULT, VOICE_THINKING_DEFAULT, VOICE_THINKING_LEVELS, VOICE_PERSONALITY_STARTERS, sanitizeVoicePersonality } from '#shared/protocol/voice.ts'
import { voiceSettingsAction, type VoiceSettingsAction } from 'hobkin/src/cli/voice-settings-contract.mjs'
import type { VoiceSettingsFile } from './settings.ts'
export { voiceSettingsAction, type VoiceSettingsAction }

const statVersion = (stat: import("node:fs").BigIntStats) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
function snapshot(path: string) {
  const dir = lstatSync(dirname(path), { bigint: true })
  const uid = process.getuid?.()
  if (!dir.isDirectory() || uid === undefined || dir.uid !== BigInt(uid) || (dir.mode & 0o022n) !== 0n) throw Error('Unavailable')
  let stat
  try { stat = lstatSync(path, { bigint: true }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  let raw: Record<string, unknown> = {}
  let revision = 'absent'
  if (stat) {
    if (!stat.isFile() || stat.uid !== BigInt(uid) || (stat.mode & 0o077n) !== 0n || stat.size > 64_000n) throw Error('Unavailable')
    revision = statVersion(stat)
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value) || statVersion(lstatSync(path,{ bigint:true })) !== revision) throw Error('Unavailable')
    raw = value as Record<string, unknown>
  }
  const version = createHash('sha256').update(`${dir.dev}:${dir.ino}:${revision}`).digest('hex')
  return { raw, version }
}
function view({raw,version}: ReturnType<typeof snapshot>) {
  const personality = sanitizeVoicePersonality(raw.personality)
  return {version, enabled: typeof raw.enabled === 'boolean' ? raw.enabled : null,
    persona: VOICE_NAMES.find(id => raw.voice === id) ?? VOICE_NAME_DEFAULT,
    thinking: VOICE_THINKING_LEVELS.find(id => raw.thinking === id) ?? VOICE_THINKING_DEFAULT,
    personality: VOICE_PERSONALITY_STARTERS.find(starter => starter.prompt === personality)?.id ?? (personality ? 'custom' : 'none'),
    credentials: {savedKey: typeof raw.apiKey === 'string' && !!raw.apiKey.trim(), savedReference: typeof raw.opRef === 'string' && !!raw.opRef.trim()},
    scope: 'persisted-selection' as const,
  }
}
/** Host-only persisted choices. Never detect/unlock credentials or alter an active capture.
 * Enabling/disabling needs the existing native save handler (disable ends live capture).
 * Other edits are saved for future voice sessions, not evidence of active settings. */
export function voiceSettings(settings: VoiceSettingsFile, action: VoiceSettingsAction) {
  if (!voiceSettingsAction(action) || action.kind === 'voice-settings-focus') return {status:'invalid' as const}
  try {
    const path = settings.path
    const before = snapshot(path)
    if (action.kind === 'voice-settings-get') return {status:'ok' as const, settings:view(before)}
    if (before.version !== action.version) return {status:'conflict' as const}
    if (action.field === 'enabled') return {status:'handoff' as const, field:'enabled' as const}
    const next = {...before.raw}
    switch (action.field) {
      case 'thinking': next.thinking = action.value; break
      case 'persona': next.voice = action.value; break
      case 'starter': next.personality = VOICE_PERSONALITY_STARTERS.find(starter => starter.id === action.value)!.prompt; break
      case 'personality': delete next.personality; break
    }
    if (snapshot(path).version !== before.version) return {status:'conflict' as const}
    const temp = `${path}.operator-${randomBytes(12).toString('hex')}`
    try {
      writeFileSync(temp, `${JSON.stringify(next,null,2)}\n`, {mode:0o600,flag:'wx'})
      if (snapshot(path).version !== before.version) return {status:'conflict' as const}
      renameSync(temp,path)
    } finally { try { unlinkSync(temp) } catch { /* already renamed */ } }
    return {status:'saved' as const, settings:view(snapshot(path))}
  } catch { return {status:'unavailable' as const} }
}
