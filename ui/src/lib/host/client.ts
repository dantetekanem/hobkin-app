import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { CommandArgs, CommandName, CommandResults } from '#shared/commands/registry.ts'
import type { PresenceMessage } from '#shared/protocol/messages.ts'
import type { BlogIllustrationResult } from '#shared/protocol/blog-illustration.ts'
import type { QuestionReply, StepsReply } from '#shared/protocol/question.ts'
import type { ShownFacts } from '#shared/protocol/timings.ts'
import type { HostTiers, TiersChange } from '#shared/tiers/tiers.ts'
import { inMacWindow } from '../native.ts'
import { reloadWhenSafe } from '../window-updates.ts'
import { HostConnection, type HostAddress } from './connection.ts'
import { discoverHost } from './discover.ts'
import { explainRefusal } from './refusal.ts'
import { applyHostMessage, applyLink, initialHostState, isLive, type HostState } from './state.ts'
import { followWatching, Watched } from './watch.ts'

/** The window's one store and connection, how many hold the connection open, and the jobs it watches. */
interface Kept {
  store: StoreApi<HostState>
  connection: HostConnection
  holds: number
  /** Left out by a pair kept from before watching: its connection reads every feed whole until the window reloads. */
  watched?: Watched
}

function mainDesktopWindow(): boolean {
  if (!inMacWindow() || window.top !== window) return false
  // A canvas child webview and a browser preview must not advertise another window seat.
  try { return getCurrentWebview().label === 'main' } catch { return false }
}

function hostSelector() {
  const named = new URLSearchParams(globalThis.location?.search).get('host') ?? ''
  const port = /^\d{1,5}$/.test(named) && +named >= 1024 && +named <= 65535 ? String(+named) : ''
  return { port, key: `hobkin-host-addr:${globalThis.location?.origin ?? ''}:${port}` }
}

function validHint(value: unknown, port: string): HostAddress | null {
  if (!value || typeof value !== 'object' || !('url' in value) || typeof value.url !== 'string' ||
      !('token' in value) || typeof value.token !== 'string' || !value.token) return null
  const url = new URL(value.url)
  if (!['ws:', 'wss:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/' || (port && url.port !== port)) return null
  return { url: url.origin, token: value.token }
}

function cacheConfirmed(address: HostAddress, home: string): void {
  try {
    const { port, key } = hostSelector()
    const hint = validHint(address, port)
    if (hint) sessionStorage.setItem(key, JSON.stringify({ ...hint, home }))
    else sessionStorage.removeItem(key)
  } catch { /* The live socket works without storage. */ }
}

function keep(): Kept {
  const store = createStore<HostState>(() => initialHostState)
  const connection = new HostConnection({
    discover: discoverHost,
    onConfirmed: cacheConfirmed,
    // The mounted reader imports app stores which themselves may use this module. Load it only for an admitted request.
    ...(mainDesktopWindow() ? { createUiDrive: async () => (await import('../../app/ui-drive-window.ts')).createMountedUiDrive() } : {}),
    onMessage: (message) => store.setState((state) => applyHostMessage(state, message), true),
    onLink: (link) => store.setState((state) => applyLink(state, link), true),
  })
  const watched = new Watched()
  followWatching(store, watched, (message) => connection.send(message))
  return { store, connection, holds: 0, watched }
}

// The pair lives on globalThis, so when a hot update runs this file again it finds the running pair instead of
// making a second one that nothing starts, which left the window on sample data. The window keeps the connection
// code it opened with until it reloads. A copy of this file from before kept nothing here: its window reloads once.
const holder = globalThis as { __hobkinHost?: Kept }
if (!holder.__hobkinHost && typeof document !== 'undefined' && document.getElementById('root')?.hasChildNodes()) reloadWhenSafe()
// Older connections kept through a hot update cannot deliver the new live notification.
if (holder.__hobkinHost && !holder.__hobkinHost.connection.subscribeAgentRequestFailures && typeof document !== 'undefined') reloadWhenSafe()
const kept = (holder.__hobkinHost ??= keep())
const { connection } = kept
const watched = (kept.watched ??= new Watched())

/** Everything the host has told this window. Components read it through the hooks in `hooks.ts`. */
export const hostStore = kept.store

const rejectedLive = new WeakSet<HostAddress>()

/** Reuse the authenticated socket's address, without another discovery round trip. */
export function getLiveHostAddress(): HostAddress | null {
  const live = hostStore.getState().link === 'open' ? connection.getLiveHostAddress?.() : null
  return live && !rejectedLive.has(live) ? live : null
}

/** A confirmed address from before reload is only a hint, and only for this selector in this tab. */
export function getCachedHostAddress(): HostAddress | null {
  const live = getLiveHostAddress()
  if (live) return live
  try {
    const { port, key } = hostSelector()
    return validHint(JSON.parse(sessionStorage.getItem(key) ?? 'null'), port)
  } catch { return null }
}

/** Select only this host's review memory, including during reload before the new main hello. */
export function confirmedHomeForAddress(address: HostAddress): string | null {
  // A fresh discovery can match a main address rejected for reuse; its authenticated home is still known.
  const live = hostStore.getState().link === 'open' ? connection.getLiveHostAddress?.() : null
  if (live) return live.url === address.url && live.token === address.token ? hostStore.getState().home : null
  try {
    const { port, key } = hostSelector()
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    const hint = validHint(saved, port)
    return hint?.url === address.url && hint.token === address.token && typeof saved.home === 'string' ? saved.home : null
  } catch { return null }
}

export function clearCachedHostAddress(failing?: HostAddress | null): void {
  const live = getLiveHostAddress()
  if (failing && live === failing) rejectedLive.add(live)
  try {
    const { key, port } = hostSelector()
    if (failing) {
      const saved = validHint(JSON.parse(sessionStorage.getItem(key) ?? 'null'), port)
      if (!saved || saved.url !== failing.url || saved.token !== failing.token) return
      // An equal-valued address may have authenticated again since this voice attempt began.
      if (live && live !== failing && live.url === saved.url && live.token === saved.token) return
    }
    sessionStorage.removeItem(key)
  } catch { /* Storage unavailable. */ }
}

/** Hears new agent/provider request failures, including retries and agents the window does not watch. */
export function subscribeAgentRequestFailures(listener: () => void): () => void {
  return connection.subscribeAgentRequestFailures?.(listener) ?? (() => {})
}

/** Holds a job watched, so a host that takes watching sends its whole steps, until the function it returns lets go. */
export function watchJob(job: string): () => void {
  return watched.hold(job)
}

/** Calls `listener` with the jobs watched each time they change. Returns how to stop. */
export function onWatchedChange(listener: (jobs: readonly string[]) => void): () => void {
  return watched.subscribe(() => listener(watched.jobs()))
}

/**
 * Connects to the host and keeps the connection up. Returns how to let go of it. It closes a moment after the last
 * hold lets go, so a hot update, which lets go and takes hold again at once, keeps it open.
 */
export function startHostConnection(): () => void {
  kept.holds += 1
  connection.start()
  let held = true
  return () => {
    if (!held) return
    held = false
    kept.holds -= 1
    setTimeout(() => kept.holds === 0 && connection.stop(), 0)
  }
}

/**
 * Runs a command from the registry in the host. Every click and key that changes something goes through here,
 * so hobkin can do the same thing by the same name. Rejects with the host's reason, or with what fixes it when the
 * running host is older than this window and does not know the command yet.
 */
export function runCommand<Name extends CommandName>(name: Name, ...args: {} extends CommandArgs<Name> ? [args?: CommandArgs<Name>] : [args: CommandArgs<Name>]): Promise<CommandResults[Name]> {
  return connection.command(name, (args[0] ?? {}) as CommandArgs<Name>).catch((error: unknown) => {
    throw explainRefusal(error)
  })
}

/** A native capture is pinned at the parent pipe even if the window's WebSocket reconnects. */
export async function nativeSpeechCapture(id: string, active: boolean): Promise<void> {
  const submit = () => invoke<void>('speech_capture', { id, active })
  if (!active) return submit()
  if (!mainDesktopWindow() || !connection.waitForNativeResult) throw Error('The desktop capture guard is not available.')
  const value = await connection.waitForNativeResult(id, submit, 'Could not protect the microphone. Try again when Hobkin is connected.', 5000)
  if (!value || typeof value !== 'object' || !('ok' in value) || value.ok !== true) throw Error('The capture guard could not be confirmed.')
}

/** Used only by the native main composer's direct submit handler, never by the command registry. */
export async function launchBlogIllustration(request: string): Promise<BlogIllustrationResult> {
  if (!mainDesktopWindow()) throw new Error('Illustrations can only be started from the desktop main Chat composer.')
  const state = hostStore.getState()
  const owner = state.snapshot.stopControls
  if (!isLive(state) || !state.snapshotReady || !owner?.epoch || owner.home !== state.home || !getLiveHostAddress() || !connection.waitForBlogIllustration) {
    throw new Error('Not submitted: connect to the local hobkin owner first.')
  }
  const id = crypto.randomUUID()
  const submittedAt = Date.now()
  return connection.waitForBlogIllustration(id, () => invoke<void>('launch_blog_illustration', { id, epoch: owner.epoch, submittedAt, request }))
}

/** Tells hobkin whether the user is here, for its rules about when to ask something. */
export function reportPresence(presence: Omit<PresenceMessage, 'type'>): void {
  connection.send({ type: 'presence', ...presence })
}

/** Tells the host how soon a reply's first words reached the window and showed. Only a host whose hello said it takes timings hears it: one from before closes on a message it does not know. */
export function reportShown(facts: ShownFacts): void {
  if (kept.store.getState().timings === true) connection.send({ type: 'shown', ...facts })
}

/** Answers the question hobkin is asking: one of its choices by value, or the user's own words, or for one asked in steps, an answer for each. */
export async function answerQuestion(id: string, answer: QuestionReply | StepsReply, revision?: string): Promise<void> {
  await runCommand('question.answer', { id, ...answer, ...(revision ? { revision } : {}) })
}

/** "Later": the question leaves the screen and waits under Action items, as it does by itself after thirty seconds. */
export async function deferQuestion(id: string, revision?: string): Promise<void> {
  await runCommand('question.defer', { id, ...(revision ? { revision } : {}) })
}

/** A thinking level hobkin's main conversation takes. */
export type MainEffort = NonNullable<CommandArgs<'models.select'>['effort']>

/**
 * Chooses hobkin's main model, as `provider/id` from `useModels().models`, and optionally its thinking level, one of
 * that model's `thinking`. hobkin saves both in its config.json and the open conversation goes on with them at once.
 * Without a level, hobkin keeps the one it has. Rejects with the host's reason, such as a provider that is not
 * connected. The conversation's model shows in `useMainModel()` once applied.
 */
export function selectMainModel(model: string, effort?: MainEffort): Promise<CommandResults['models.select']> {
  return runCommand('models.select', { model, ...(effort ? { effort } : {}) })
}

/** Reads hobkin's tiers from its config.json: the chat's model, each tier as it runs now, and the tier of each review role. */
export function readTiers(): Promise<HostTiers> {
  return runCommand('tiers.read')
}

/**
 * Saves tiers and review roles in hobkin's config.json, all in one write or none, and answers the tiers as saved. A tier
 * given null follows again. Rejects with the host's reason, such as a model Pi cannot use now.
 */
export function applyTiers(change: TiersChange): Promise<HostTiers> {
  return runCommand('tiers.apply', change)
}
