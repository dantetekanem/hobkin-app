import { isVoiceSettingsFocusReceipt, matchesVoiceSettingsFocus } from './voice-settings-contract.mjs';

export const voicePresets = ['tars','alfred','jarvis','elder','arthur','friday','evelyn'];
export const voiceOps = ['open','status','start','end','pause','resume','cancel','interrupt','retry','settings','companion'];
const screens = ['home','reports','routines','actions','reviews','work','world','yolo','ludicrous','project','proof','agent','mind','digest','review','settings','integrations','skills','extensions','memory','canvas','integration-screen'];
const phases = ['closed','idle','connecting','listening','thinking','speaking','paused','error'];
const activity = ['running','done','error'];
const controls = {
  closed: [], idle: ['start','end','settings','companion'], connecting: ['end','settings','companion'],
  listening: ['end','pause','settings','companion'], thinking: ['end','pause','resume','cancel','settings','companion'],
  speaking: ['end','pause','resume','interrupt','settings','companion'], paused: ['end','resume','settings','companion'],
  error: ['end','retry','settings','companion'],
};
export const voiceControlsForPhase = phase => phases.includes(phase) ? controls[phase] : [];
const shape = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));

export function isVoiceWindowAction(v) {
  return voiceOps.includes(v?.op) && v.kind === 'voice-window' && (v.op === 'companion'
    ? shape(v,['kind','op','preset']) && voicePresets.includes(v.preset)
    : shape(v,['kind','op']));
}
export function parseVoiceWindow(command, args) {
  const words = [...args];
  const json = words.at(-1) === '--json';
  if (json) words.pop();
  const op = command === 'open' && words.shift() === 'voice' ? 'open' : command === 'voice' ? words.shift() : null;
  const action = {kind:'voice-window',op,...(op === 'companion' ? {preset:words.shift()} : {})};
  if (words.length || !isVoiceWindowAction(action)) throw Error('Invalid Voice Mode command. Run hobkin voice --help.');
  return {action,json};
}

export function isVoiceWindowView(v) {
  const r = v?.voice;
  if (!shape(v,['screen','revision','visible','focus','overlay','selection','voice']) || !screens.includes(v.screen) ||
      !Number.isSafeInteger(v.revision) || v.revision < 0 || v.visible !== true || v.focus !== null || v.selection !== null ||
      !shape(r,['op','status','phase','preset','settings','controls','activity',...(r?.op === 'companion' ? ['targetPreset'] : [])]) ||
      !voiceOps.includes(r.op) || !['observed','applied','human-handoff'].includes(r.status) || !phases.includes(r.phase) ||
      !voicePresets.includes(r.preset) || r.op === 'companion' && !voicePresets.includes(r.targetPreset) ||
      typeof r.settings !== 'boolean' || v.overlay !== (r.phase === 'closed' ? null : 'voice') ||
      !Array.isArray(r.controls) || r.controls.length > voiceOps.length || !r.controls.every(c => controls[r.phase].includes(c)) ||
      new Set(r.controls).size !== r.controls.length || r.controls.includes('companion') && !r.settings ||
      !Array.isArray(r.activity) || r.activity.length > 10 || !r.activity.every(s => activity.includes(s))) return false;
  return r.phase !== 'closed' || !r.settings && r.activity.length === 0;
}
export function matchesVoiceWindow(a, v) {
  if (!isVoiceWindowAction(a) || !isVoiceWindowView(v) || a.op !== v.voice.op) return false;
  const r = v.voice;
  switch(a.op) {
    case 'status': return r.status === 'observed';
    case 'companion': return r.targetPreset === a.preset && r.status === 'human-handoff' && r.controls.includes('companion');
    case 'start': case 'resume': case 'retry': return r.status === 'human-handoff' && r.controls.includes(a.op);
    case 'open': return r.status === 'applied' && r.phase !== 'closed';
    case 'end': return r.status === 'applied' && r.phase === 'closed';
    case 'pause': return r.status === 'applied' && r.phase === 'paused';
    case 'cancel': case 'interrupt': return r.status === 'applied' && ['listening','paused','thinking','speaking'].includes(r.phase);
    case 'settings': return r.status === 'applied' && r.phase !== 'closed' && r.settings;
    default: return false;
  }
}
export function isVoiceFocusView(v) {
  return shape(v,['screen','revision','visible','focus','overlay','selection','voiceSettingsFocus']) && v.screen === 'settings' &&
    Number.isSafeInteger(v.revision) && v.revision >= 0 && v.visible === true && v.focus === null && v.overlay === null && v.selection === null &&
    isVoiceSettingsFocusReceipt(v.voiceSettingsFocus) && v.voiceSettingsFocus.status === 'handoff';
}
export function matchesVoiceFocusView(a,v) {
  return isVoiceFocusView(v) && matchesVoiceSettingsFocus(a,v.voiceSettingsFocus);
}
