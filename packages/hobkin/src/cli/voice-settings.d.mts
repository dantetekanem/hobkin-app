export * from './voice-settings-contract.mjs';
import type {VoiceSettingsAction} from './voice-settings-contract.mjs';
export function runVoiceSettings(root:string,parsed:{action:VoiceSettingsAction,json:boolean}):Promise<string>;
