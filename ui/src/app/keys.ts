import { reloadWhenSafe } from '@/lib/window-updates.ts'
import { Channel, invoke } from '@tauri-apps/api/core'
import { useEffect } from 'react'
import { inMacWindow } from '@/lib/native.ts'
import { useBlocks } from '@/features/agent-activity/blocks.ts'
import { boardAt, canvasShowingNow, closeCanvasFromKeys, mainCanvasInMenu, saveCanvas } from '@/features/canvas-panel/controls.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { promptPress, talkBoxOf, useAgentPrompt } from '@/features/chat/prompt-target.ts'
import { agentGroups } from '@/features/hobkins/list.ts'
import { useNewHobkin } from '@/features/hobkins/store.ts'
import { toggleMind } from '@/features/main-agent/route.ts'
import { toggleAudioShortcut } from '@/features/voice/audio-note.ts'
import { canStopDictation, toggleDictation, useDictation } from '@/features/voice/dictation-window.ts'
import { useVoice } from '@/features/voice/store.ts'
import { useNerdStats } from '@/features/settings/nerd-stats-store.ts'
import { useSettings } from '@/features/settings/store.ts'
import { pressEndOf } from '@/features/work/end-agent.ts'
import { focusAgentsDock } from './AgentsDock.tsx'
import { answerNext, nextAgentQuestion, runningAgents } from './running-agents.ts'
import { besideAgent, keyboardHomeFor, resolveEscape, resolveKey, type KeyAction, type KeyContext, type Zone } from './key-map.ts'
import { inOverlay, installFrameKeys } from './key-page.ts'
import { travel } from './location.ts'
import { inMenu, walkScreens, type ScreenId } from './screens.ts'
import { useView } from './view-store.ts'
import { agentInputOf, focusInput, messageInput, requestCanvasFocus } from './focus.ts'
import { useDockOrder } from './dock-order.ts'
import { separateShown, shownGridNow, useGrids } from './grid-store.ts'
export { focusCanvas, focusInput } from './focus.ts'

/**
 * Carries out the frame's keyboard map on the page. The map itself is `key-map.ts`.
 * Everything in the app can be done without a mouse. The message input is home: Escape leads back to it.
 *
 * A screen or panel that uses a key itself calls preventDefault, and the frame then leaves that key alone.
 */

/**
 * The screens Command with a number opens, in order: the menu's own, then a review, Settings or Integrations while
 * one is open, then the main canvas while the menu shows it. Agents are not here. They are reached with Down and
 * walked with Up and Down.
 */
export function visibleScreens(): ScreenId[] {
  const { openReview, screen } = useView.getState()
  return walkScreens({
    screen,
    reviewOpen: openReview !== null,
    outOfMenu: useSettings.getState().screensOutOfMenu,
    canvasOpen: safely(() => mainCanvasInMenu(), false),
  })
}

/** The rows of the list that is veiling the chat. */
function veilRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-chat-veil] [data-veil-list]:not([inert]) [data-veil-row]')]
}

function zoneOf(target: EventTarget | null): Zone {
  if (!(target instanceof Element)) return 'other'
  if (target === messageInput()) return 'input'
  if (target.closest('[data-agents-dock]')) return 'agents'
  if (target.closest('[data-chat-veil]')) return 'veil'
  // A canvas's area, its drawing and its controls in the menu are the canvas too (040-canvas-board).
  if (target.closest('[data-canvas-screen], [data-canvas-board], [data-canvas-controls]')) return 'canvas'
  return 'other'
}

/** A part of the page that fails to read is logged and taken as nothing, so the other keys keep working. */
function safely<T>(read: () => T, otherwise: T): T {
  try {
    return read()
  } catch (error) {
    console.error('[keys]', error)
    return otherwise
  }
}

/** A text field, where Command with Left and Right move the caret to the ends of the line. */
const typingIn = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'))

function contextOf(target: EventTarget | null): KeyContext {
  const { screen, veil } = useView.getState()
  // The full prompt is open on the main chat's draft or on an agent's talk box.
  const promptOpen = useChat.getState().draft.place === 'editor' || useAgentPrompt.getState().agent !== null
  return {
    zone: zoneOf(target),
    messageEmpty: (messageInput()?.value.length ?? 0) === 0,
    screens: visibleScreens(),
    screen,
    inOverlay: safely(() => inOverlay(target, document), false),
    veilOpen: veil !== null,
    veilSection: veil,
    dialog: useNewHobkin.getState().open ? 'new-hobkin' : useNerdStats.getState().open ? 'nerd-stats' : promptOpen ? 'prompt' : undefined,
    get asking() { return nextAgentQuestion() !== null },
    sharing: safely(() => shownGridNow() !== null, false),
    outOfMenu: useSettings.getState().screensOutOfMenu,
    typing: typingIn(target),
    agentComposer: target instanceof Element && target.matches('[data-agent-input]'),
    dictating: canStopDictation(useDictation.getState()),
    board: safely(() => boardAt(target), null),
    canvasShowing: safely(() => canvasShowingNow(), null),
  }
}

/** Does what the map asked. False when there was nothing to do it with, so the key keeps its usual meaning. */
function perform(action: KeyAction, event?: KeyboardEvent): boolean {
  const view = useView.getState()
  switch (action.do) {
    case 'open-screen':
      // The canvas is a place with a way back of its own, kept as it opens. A page of the menu's first row starts a new
      // trail, as its item does; a page open for now, such as Settings, is a place on the trail.
      if (action.screen === 'canvas') view.openCanvasPlace()
      else if (inMenu(action.screen, useSettings.getState().screensOutOfMenu)) view.openMenuScreen(action.screen)
      else view.openScreen(action.screen)
      if (action.focusCanvas) {
        view.engageCanvas()
        requestCanvasFocus()
      } else view.disengageCanvas()
      return true
    case 'focus-input':
      view.closeAgentCanvas()
      view.closeVeil()
      // Going home gives the chat its room back.
      view.disengageCanvas()
      focusInput()
      return true
    case 'focus-agents':
      return focusAgentsDock()
    case 'open-veil':
      view.openVeil(action.section)
      return true
    case 'veil-move':
      view.moveVeil(action.delta, veilRows().length)
      requestAnimationFrame(() => document.querySelector('[data-chat-veil] [data-veil-row][data-active="true"]')?.scrollIntoView({ block: 'nearest' }))
      return true
    case 'veil-choose':
      veilRows()[view.veilActive]?.click()
      return true
    case 'close-veil':
      view.closeVeil()
      // Back on an agent's screen, the keyboard stays on it: the message input would close it.
      if (keyboardHomeFor(useView.getState().screen) === 'canvas') requestCanvasFocus()
      else focusInput()
      return true
    case 'open-spotlight':
      // It takes the keyboard itself as it opens, and gives it back when it closes.
      view.openSpotlight()
      return true
    case 'new-hobkin':
      // The New hobkin sheet takes the keyboard as it opens, as the spotlight does.
      view.closeVeil()
      useNewHobkin.getState().openSheet()
      return true
    case 'close-new-hobkin':
      useNewHobkin.getState().closeSheet()
      return true
    case 'open-prompt': {
      // The editor takes the keyboard as it opens and gives it back to whatever had it when it closes. From an agent's
      // talk box it writes that box's message, and anywhere else the main chat's (`prompt-target.ts`).
      const chat = useChat.getState()
      const press = promptPress({
        chatOpen: chat.draft.place === 'editor',
        agentOpen: useAgentPrompt.getState().agent,
        typingTo: talkBoxOf(document.activeElement),
      })
      // The same key closes it, with the words left where they were written, so nothing is lost.
      if (press.do === 'toggle-chat') chat.change({ type: 'editor-toggled' })
      else useAgentPrompt.setState({ agent: press.do === 'open-agent' ? press.agent : null })
      return true
    }
    case 'toggle-nerd-stats':
      useNerdStats.getState().toggle()
      return true
    case 'open-integrations':
      view.closeVeil()
      view.toggleIntegrations()
      if (useView.getState().screen === 'integrations') requestCanvasFocus()
      else focusInput()
      return true
    case 'open-settings':
      view.closeVeil()
      view.toggleSettings()
      // Opening hands the keyboard to Settings, which puts it on its first control. Closing sends it home.
      if (useView.getState().screen === 'settings' || keyboardHomeFor(useView.getState().screen) === 'canvas') requestCanvasFocus()
      else focusInput()
      return true
    case 'answer-agent':
      return answerNext()
    case 'leave-screen':
      // Back one place along the trail (053), and the page there gets the tab, row and scroll it kept.
      view.leave()
      // Leaving a review, a proof run or a project returns the keyboard to the page it was opened from, onto its row.
      if (view.screen === 'review' || view.screen === 'proof' || view.screen === 'project') {
        requestCanvasFocus()
      } else if (view.screen === 'world' || view.screen === 'yolo' || view.screen === 'ludicrous') {
        // Onto the control that opened it, where the page back there has one.
        requestCanvasFocus(`[data-opens="${view.screen}"]`)
      } else if (useView.getState().screen === 'settings') {
        // Back in Settings, onto the button that opened the page just left.
        requestCanvasFocus(`[data-opens="${view.screen}"]`)
      } else if (keyboardHomeFor(useView.getState().screen) === 'canvas') {
        // Back on an agent's screen, the keyboard stays on it: the message input would close it.
        requestCanvasFocus()
      } else {
        useView.getState().disengageCanvas()
        focusInput()
      }
      return true
    case 'toggle-mind':
      toggleMind()
      return true
    case 'toggle-audio-note':
      return event?.isTrusted ? toggleAudioShortcut(view.screen === 'agent' ? view.openAgent : 'main') : false
    case 'toggle-dictation':
      return event ? toggleDictation(view.screen === 'agent' ? view.openAgent : 'main', event) : false
    case 'toggle-dictation-screen':
      return event ? toggleDictation(view.screen === 'agent' ? view.openAgent : 'main', event, document, { screenCapture: true }) : false
    case 'toggle-voice':
      useVoice.getState().toggle()
      return true
    case 'toggle-blocks':
      useBlocks.getState().toggleAll()
      return true
    case 'end-agent':
      // The same press as End on the page: the first asks, the next ends a durable hobkin or force stops a run.
      return pressEndOf(view.openAgent)
    case 'separate-agent':
      // The same as Separate in the open page's header: it leaves the screen, and the others stay.
      return separateShown()
    case 'reload':
      reloadWhenSafe()
      return true
    case 'go-back':
    case 'go-forward':
      // As with Command and a number, the keyboard goes along into the canvas. At either end nothing moves, and the
      // key is still the frame's: the window never leaves the app.
      if (travel(action.do === 'go-back' ? -1 : 1)) {
        view.engageCanvas()
        requestCanvasFocus()
      }
      return true
    case 'close-canvas':
      closeCanvasFromKeys(action.owner)
      return true
    case 'save-canvas':
      saveCanvas(action.owner)
      return true
    case 'switch-agent': {
      const next = besideAgent(
        agentGroups(runningAgents(), useGrids.getState().grids, useDockOrder.getState().order).walk.map((agent) => agent.id),
        view.openAgent,
        action.step,
      )
      if (next === null) return false
      view.openAgentCanvas(next)
      // Its own talk box: an agent sharing the screen has the others' beside it.
      requestCanvasFocus(agentInputOf(next))
      return true
    }
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return
  const action = resolveKey(
    { key: event.key, code: event.code, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, repeat: event.repeat },
    contextOf(event.target),
  )
  if (!action || !perform(action, event)) return
  event.preventDefault()
  // Command+Enter has done its work. A control that reads any Enter, as the agents list opens an agent with it, must not see it too.
  if (event.key === 'Enter' && event.metaKey) event.stopPropagation()
}

function onEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  const action = resolveEscape(contextOf(event.target), event.defaultPrevented)
  if (action) perform(action)
}

/** The app starts with the keyboard in the message input. The listeners are the page's own, below. */
export function useFrameKeys(): void {
  const agent = useView(state => state.screen === 'agent' ? state.openAgent : null)
  useEffect(() => {
    if (!agent || !inMacWindow()) return
    const receiver = new Channel<void>()
    receiver.onmessage = () => {
      const view = useView.getState()
      if (view.screen === 'agent' && view.openAgent === agent) pressEndOf(agent)
    }
    // Older shells use the DOM listener. A shell that handles the key consumes it before WebKit.
    void invoke('agent_end_key', { receiver }).catch(() => {})
    return () => {
      receiver.onmessage = () => {}
      void invoke('agent_end_key', { receiver: null }).catch(() => {})
    }
  }, [agent])
  const voiceTarget = agent ?? 'main'
  useEffect(() => {
    if (!inMacWindow()) return
    const receiver = new Channel<boolean>()
    const audio = new Channel<void>()
    audio.onmessage = () => { toggleAudioShortcut(voiceTarget) }
    void invoke('audio_note_key', { receiver: audio }).catch(() => {})
    // Capture the original recipient. A delayed native press must not start the next agent.
    receiver.onmessage = (screenCapture) => {
      toggleDictation(voiceTarget, 'native', document, { screenCapture: screenCapture === true })
    }
    void invoke('agent_voice_key', { receiver }).catch(() => {})
    return () => {
      receiver.onmessage = () => {}
      audio.onmessage = () => {}
      void invoke('audio_note_key', { receiver: null }).catch(() => {})
      void invoke('agent_voice_key', { receiver: null }).catch(() => {})
    }
  }, [voiceTarget])
  useEffect(() => {
    if (!inMacWindow()) return
    const receiver = new Channel<void>()
    receiver.onmessage = () => {
      useVoice.getState().toggle()
    }
    // Older shells fall back to the DOM listener in key-map.ts; a rebuilt shell routes Ctrl+Cmd+E even past a focused child browser.
    void invoke('voice_toggle_key', { receiver }).catch(() => {})
    return () => {
      receiver.onmessage = () => {}
      void invoke('voice_toggle_key', { receiver: null }).catch(() => {})
    }
  }, [])
  useEffect(() => {
    // A reload restores an agent too; startup focus must not look like a request to leave it.
    if (useView.getState().screen === 'agent') requestCanvasFocus()
    else focusInput()
  }, [])
}

// Each time this module loads, a hot update among them, the page's one pair of listeners starts calling these.
installFrameKeys(window, { capture: onKeyDown, bubble: onEscape })
