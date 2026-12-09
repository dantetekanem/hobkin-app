export type VoiceSettingsAction = {kind:'voice-settings-get'} | {kind:'voice-settings-focus'; field:'enabled'|'api-key'|'op-ref'|'personality'|'setup'} | {kind:'voice-settings-set'; version:string} & ({field:'enabled';value:'on'|'off'} | {field:'thinking';value:'low'|'medium'|'high'} | {field:'persona';value:'tars'|'alfred'|'jarvis'|'elder'|'arthur'|'friday'|'evelyn'} | {field:'starter';value:'tars'|'butler'|'cofounder'|'mentor'} | {field:'personality';value:'clear'});
export const VOICE_SETTINGS_HELP: string;
export function voiceSettingsAction(action: unknown): action is VoiceSettingsAction;
export function parseVoiceSettings(args: readonly string[]): { action: VoiceSettingsAction; json: boolean };
export type VoiceSettingsFocusAction = Extract<VoiceSettingsAction,{kind:'voice-settings-focus'}>;
export type VoiceSettingsFocusReceipt = VoiceSettingsFocusAction & {status:'handoff'|'pending'|'unavailable'};
export function isVoiceSettingsFocusReceipt(value:unknown): value is VoiceSettingsFocusReceipt;
export function matchesVoiceSettingsFocus(action:unknown,receipt:unknown):boolean;
