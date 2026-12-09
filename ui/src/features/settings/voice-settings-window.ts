import { voiceSettingsAction, type VoiceSettingsFocusAction, type VoiceSettingsFocusReceipt } from 'hobkin/src/cli/voice-settings-contract.mjs'
import { applyLiveSettings } from './live-window.ts'
import { mountedSettingsTarget } from './section-navigation.ts'
import { hostStore } from '../../lib/host/client.ts'

/** Focus only the explicitly admitted native control; never read drafts, submit or follow the link. */
export async function focusVoiceSettings(action: VoiceSettingsFocusAction, signal: AbortSignal): Promise<VoiceSettingsFocusReceipt> {
  const reply = (status: VoiceSettingsFocusReceipt['status']): VoiceSettingsFocusReceipt => ({kind: 'voice-settings-focus', field: action.field, status})
  if(!voiceSettingsAction(action)||action.kind!=='voice-settings-focus'||signal.aborted) return reply('unavailable')
  const host = hostStore.getState()
  const opened = await applyLiveSettings({kind:'open-settings',section:'voice'},signal)
  if(opened.status!=='applied') return reply(opened.status==='pending'?'pending':'unavailable')
  if(signal.aborted||document.hidden||!document.hasFocus()||hostStore.getState().epoch!==host.epoch||hostStore.getState().home!==host.home) return reply('unavailable')
  const section=mountedSettingsTarget(document,'voice')
  const controls=section?.querySelectorAll<HTMLElement>(`[data-voice-settings-field="${action.field}"]`)
  if(controls?.length!==1) return reply('unavailable')
  const control=controls[0]!
  if(!control.isConnected||!control.getClientRects().length||control.matches(':disabled,[aria-disabled="true"]')||control.closest('[inert],[hidden],[aria-hidden="true"],[data-base-ui-inert]')||document.activeElement!==section) return reply('unavailable')
  control.scrollIntoView({block:'nearest',inline:'nearest'})
  control.focus({preventScroll:true})
  return reply(!signal.aborted&&document.hasFocus()&&document.activeElement===control&&mountedSettingsTarget(document,'voice')===section?'handoff':'unavailable')
}
