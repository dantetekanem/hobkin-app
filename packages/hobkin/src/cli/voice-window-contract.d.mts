export const voicePresets: readonly ['tars','alfred','jarvis','elder','arthur','friday','evelyn'];
export type VoicePreset=typeof voicePresets[number];
export const voiceOps: readonly ['open','status','start','end','pause','resume','cancel','interrupt','retry','settings','companion'];
export type VoiceOp=typeof voiceOps[number];
export type VoiceWindowAction={kind:'voice-window';op:Exclude<VoiceOp,'companion'>}|{kind:'voice-window';op:'companion';preset:VoicePreset};
export type VoiceWindowReceipt={op:VoiceOp;status:'observed'|'applied'|'human-handoff';phase:'closed'|'idle'|'connecting'|'listening'|'thinking'|'speaking'|'paused'|'error';preset:VoicePreset;targetPreset?:VoicePreset;settings:boolean;controls:VoiceOp[];activity:('running'|'done'|'error')[]};
export function isVoiceWindowAction(v:unknown):v is VoiceWindowAction;
export function isVoiceWindowView(v:unknown):boolean;
export function matchesVoiceWindow(a:unknown,v:unknown):boolean;
export function parseVoiceWindow(command:string,args:string[]):{action:VoiceWindowAction;json:boolean};

export function isVoiceFocusView(v:unknown):boolean;
export function matchesVoiceFocusView(a:unknown,v:unknown):boolean;

export function voiceControlsForPhase(phase:VoiceWindowReceipt['phase']):readonly VoiceOp[];
