import { isVoiceWindowAction, voiceControlsForPhase, type VoiceWindowAction, type VoiceWindowReceipt, type VoiceOp } from 'hobkin/src/cli/voice-window-contract.mjs'
import { useVoice } from './store.ts'

/** The CLI never calls start, retry, resume, or any settings choice that reconnects. */
export function mountedVoiceWindow(page: Document, offered: (node: HTMLElement) => boolean) {
  return async (action: VoiceWindowAction, mayAct: () => boolean, wait: () => Promise<void>): Promise<VoiceWindowReceipt | undefined> => {
    const buttonOffered = (node: HTMLButtonElement) => node.matches('button') && !node.disabled && !node.matches('[aria-disabled="true"]') && offered(node)
    const control = (op: VoiceOp, preset?: string) => {
      const selector = op === 'companion' ? `[data-voice-preset="${preset}"]` : `[data-voice-control="${op}"]`
      const nodes = [...page.querySelectorAll<HTMLButtonElement>(`[data-voice-overlay] ${selector}`)].filter(buttonOffered)
      return nodes.length === 1 ? nodes[0] : undefined
    }
    const drawer = () => [...page.querySelectorAll<HTMLElement>('[data-voice-overlay] [data-voice-settings-drawer]')].filter(offered).length === 1
    const overlay = () => [...page.querySelectorAll<HTMLElement>('[data-voice-overlay]')].filter(offered).length === 1
    const settled = async (condition: () => boolean) => {
      const deadline = Date.now() + 1800
      do {
        if (!mayAct()) return false
        if (condition()) return true
        await wait()
      } while (Date.now() < deadline)
      return false
    }
    if (!isVoiceWindowAction(action) || !mayAct()) return
    let state = useVoice.getState()
    let status: VoiceWindowReceipt['status'] = 'applied'
    if (action.op === 'open') {
      if (state.agent) return // Don't overlay or interfere with an agent-scoped conversation.
      // Pure native preview: no loadConfig/saveConfig, audio engine or socket.
      if (!state.open) useVoice.setState({open:true,phase:'idle',paused:false,error:null,errorCode:null,tools:[],transcript:[],settingsOpen:false,statusDetail:null,keySource:null})
      if (!await settled(overlay)) return
    } else if (action.op === 'status') {
      status = 'observed'
      if (state.open && !overlay()) return
    } else {
      if (!state.open || !overlay()) return
      if (action.op === 'companion') {
        if (!state.settingsOpen) {
          if (!control('settings')) return
          state.setSettingsOpen(true)
        }
        if (!await settled(() => Boolean(control('companion', action.preset)))) return
      }
      if (!mayAct()) return
      const node = control(action.op, action.op === 'companion' ? action.preset : undefined)
      if (!node) return
      state = useVoice.getState()
      if (!voiceControlsForPhase(state.phase).includes(action.op)) return
      switch (action.op) {
        case 'cancel':
          if (state.phase !== 'thinking') return
          state.interrupt()
          break
        case 'interrupt':
          if (state.phase !== 'speaking') return
          state.interrupt()
          break
        case 'end':
          state.end()
          if (!await settled(() => !overlay())) return
          break
        case 'settings':
          state.setSettingsOpen(true)
          if (!await settled(drawer)) return
          break
        case 'pause':
          if (state.paused || !['listening','thinking','speaking'].includes(state.phase)) return
          state.togglePause()
          break
        default:
          if (!page.hasFocus()) return
          node.focus()
          if (!page.hasFocus() || page.activeElement !== node) return
          status = 'human-handoff'
      }
    }
    if (!mayAct()) return
    state = useVoice.getState()
    const phase = state.open ? state.phase : 'closed'
    const settings = state.open && state.settingsOpen && drawer()
    const controls = voiceControlsForPhase(phase).filter(op => op === 'companion'
      ? settings && [...page.querySelectorAll<HTMLButtonElement>('[data-voice-overlay] [data-voice-preset]')].some(buttonOffered)
      : Boolean(control(op)))
    return {op:action.op,status,phase,preset:state.voice,...(action.op==='companion'?{targetPreset:action.preset}:{}),settings,controls,activity:state.open?state.tools.slice(-10).map(tool=>tool.status):[]}
  }
}
