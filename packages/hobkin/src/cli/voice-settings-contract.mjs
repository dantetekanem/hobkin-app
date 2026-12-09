export const fields = Object.freeze({ enabled: ['on','off'], thinking: ['low','medium','high'], persona: ['tars','alfred','jarvis','elder','arthur','friday','evelyn'], starter: ['tars','butler','cofounder','mentor'], personality: ['clear'] });
const focusFields = ['enabled','api-key','op-ref','personality','setup'];
export const version = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
export const VOICE_SETTINGS_HELP = `voice settings get | set FIELD VALUE --version VERSION | focus FIELD [--json]
  Set enabled on|off, thinking low|medium|high, persona tars|alfred|jarvis|elder|arthur|friday|evelyn,
  starter tars|butler|cofounder|mentor, personality clear. Focus enabled|api-key|op-ref|personality|setup for native human input.
  Never supply credentials or custom personality text on the command line.`;
export function voiceSettingsAction(action) {
  if (action?.kind === 'voice-settings-get') return exact(action,['kind']);
  if (action?.kind === 'voice-settings-focus') return exact(action,['kind','field']) && focusFields.includes(action.field);
  return action?.kind === 'voice-settings-set' && exact(action,['kind','field','value','version']) && typeof action.field === 'string' && Object.hasOwn(fields,action.field) && fields[action.field].includes(action.value) && version(action.version);
}
export function parseVoiceSettings(args) {
  const words = [...args];
  const json = words.at(-1) === '--json'; if (json) words.pop();
  let action;
  if (words.length === 1 && words[0] === 'get') action = {kind:'voice-settings-get'};
  if (words.length === 2 && words[0] === 'focus') action = {kind:'voice-settings-focus',field:words[1]};
  if (words.length === 5 && words[0] === 'set' && words[3] === '--version') action = {kind:'voice-settings-set',field:words[1],value:words[2],version:words[4]};
  if (!voiceSettingsAction(action)) throw Error('Invalid voice settings command. Supply only reviewed choices; use focus for human input.');
  return {action,json};
}

export function isVoiceSettingsFocusReceipt(receipt) {
  return exact(receipt,['kind','field','status']) && receipt.kind==='voice-settings-focus' && focusFields.includes(receipt.field) && ['handoff','pending','unavailable'].includes(receipt.status);
}
export function matchesVoiceSettingsFocus(action,receipt) {
  return voiceSettingsAction(action) && action.kind==='voice-settings-focus' && isVoiceSettingsFocusReceipt(receipt) && action.field===receipt.field;
}
