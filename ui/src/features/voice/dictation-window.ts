import { create } from 'zustand'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { shownGridNow } from '@/app/grid-store.ts'
import { overlayOpen } from '@/app/key-page.ts'
import { useView } from '@/app/view-store.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useAgentPrompt } from '@/features/chat/prompt-target.ts'
import { agentDraftOf, changeAgentDraft } from '@/features/work/use-agent-draft.ts'
import { confirmedHomeForAddress, getLiveHostAddress, hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { Dictation, insertSpeech, type DictationPhase } from './dictation.ts'
import { localVoiceAgent, useVoice } from './store.ts'

interface Status {
  target: string | null
  phase: DictationPhase
  startedAt?: number
  note?: string
}

const idle: Status = { target: null, phase: 'idle' }
export const useDictation = create<Status>(() => idle)
let active: Dictation | null = null

export const canStopDictation = ({ phase }: Status) => phase === 'starting' || phase === 'recording'

export function stopDictation(target: string) {
  if (useDictation.getState().target === target) active?.stop()
}

export function resolveDictation(target: string, action: 'retry' | 'discard') {
  if (useDictation.getState().target !== target) return
  if (!active) useDictation.setState(idle, true)
  else if (active.phase === 'retry') active[action]()
}

function foregroundChat() {
  const view = useView.getState()
  return view.screen === 'agent' ? view.openAgent : 'main'
}

/** A click names its own draft. V prefers the focused main input when two chats are visible. */
export function toggleDictation(recipient: string | null, gesture: 'native' | Pick<Event, 'isTrusted'> & { type?: string }, page = document): boolean {
  if (!recipient || (gesture !== 'native' && !gesture.isTrusted)) return false
  const foreground = foregroundChat()
  const shortcut = gesture === 'native' || gesture.type === 'keydown'
  // The native channel captured the screen when registered. Reject a press delayed past navigation.
  if (shortcut && recipient !== foreground) return false
  if (active) {
    if (!shortcut && useDictation.getState().target !== recipient) return false
    active.stop()
    return true
  }
  const target = shortcut && page.activeElement?.matches('textarea[data-dictation="main"]') ? 'main' : recipient
  const id = hobkinOfAgent(target)
  if (target !== 'main' && (!id || foreground !== target)) return false
  // Only the starting gesture needs a visible composer. The window owns the session and its draft thereafter.
  const interrupted = () => {
    const voice = useVoice.getState()
    return voice.open || !!voice.agent || useChat.getState().draft.place === 'editor' || !!useAgentPrompt.getState().agent
  }
  const view = useView.getState()
  if (page.hidden || view.spotlight || view.veil || shownGridNow() || interrupted() || overlayOpen(page)) return false
  const selector = `textarea[data-dictation="${target}"]:not([inert] *)`
  const input = page.querySelector<HTMLTextAreaElement>(selector)
  if (!input?.getClientRects().length || input.closest('[data-under-page], [data-covered]') || input.readOnly || input.disabled) return false
  if (shortcut && page.activeElement !== input && page.activeElement?.matches('textarea, input, select, [contenteditable="true"]')) return false

  const address = getLiveHostAddress()
  const home = address && confirmedHomeForAddress(address)
  const { epoch } = hostStore.getState()
  if (!address || !home) return false
  const url = new URL(address.url)
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return false
  const connected = () => {
    const host = hostStore.getState()
    return isLive(host) && host.home === home && host.epoch === epoch && getLiveHostAddress() === address && (!id || localVoiceAgent(host, id))
  }
  if (!connected()) return false

  // Pin every clip to the authenticated local host. Never send a recording to a cached address or a redirect.
  const request = async (signal: AbortSignal, body?: ArrayBuffer) => {
    if (!connected()) throw Error('The local connection changed.')
    const headers = new Headers({ Authorization: `Bearer ${address.token}`, 'X-Hobkin-Home': encodeURIComponent(home) })
    if (body) headers.set('Content-Type', 'application/octet-stream')
    const response = await fetch(`http://${url.host}/voice/dictation`, {
      method: body ? 'POST' : 'HEAD', body, headers, credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(body ? 85_000 : 5_000)]),
    }).catch(() => { throw Error('Could not reach local dictation. Check the Hobkin host.') })
    if (response.status === 503) throw Error('Dictation needs Hex and Whisper Large v3 Turbo installed on this Mac.')
    if (!response.ok || !connected()) throw Error('Local dictation is unavailable. Check that the Hobkin host is up to date.')
    return response
  }

  const draft = () => id ? agentDraftOf(target) : useChat.getState().draft.text
  let cursor = { text: draft(), start: input.selectionStart, end: input.selectionEnd }
  const session = new Dictation({
    ready: async signal => { await request(signal) },
    transcribe: async (pcm, signal) => {
      const response = await request(signal, pcm)
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('text' in result) || typeof result.text !== 'string') throw Error('Invalid transcript.')
      return result.text
    },
    insert(words) {
      // Never route words by current focus: the original chat may not even be mounted.
      if (session !== active || !connected()) return
      cursor = insertSpeech(cursor, draft(), words)
      if (id) changeAgentDraft(target, cursor.text)
      else useChat.getState().change({ type: 'typed', text: cursor.text })
      const focused = page.activeElement
      if (focused?.matches(selector)) page.defaultView?.requestAnimationFrame(() => {
        const field = page.querySelector<HTMLTextAreaElement>(selector)
        if (!field || field !== focused || page.activeElement !== field || field.value !== cursor.text) return
        field.setSelectionRange(cursor.start, cursor.end)
        if (cursor.end === cursor.text.length) field.scrollTop = field.scrollHeight
      })
    },
    changed(phase, note) {
      if (session !== active) return
      if (phase === 'idle') {
        active = null
        for (const off of cleanup) off()
      }
      const startedAt = phase === 'recording' ? Date.now() : undefined
      useDictation.setState({ target: phase === 'idle' && !note ? null : target, phase, startedAt, note }, true)
    },
  })
  const interrupt = () => { if (interrupted()) session.stop() }
  // A desktop switch can hide the window. Don't open a new mic unseen, but keep an existing recording.
  const visibility = () => { if (page.hidden && session.phase === 'starting') session.stop() }
  const unload = () => session.discard()
  const cleanup = [
    hostStore.subscribe(() => { if (!connected()) session.discard('Local connection changed. Dictation stopped.') }),
    useVoice.subscribe(interrupt), useChat.subscribe(interrupt), useAgentPrompt.subscribe(interrupt),
    () => page.removeEventListener('visibilitychange', visibility),
    () => page.defaultView?.removeEventListener('pagehide', unload),
  ]
  page.addEventListener('visibilitychange', visibility)
  page.defaultView?.addEventListener('pagehide', unload)
  active = session
  void session.start()
  return true
}

if (import.meta.hot) import.meta.hot.dispose(() => active?.discard())
