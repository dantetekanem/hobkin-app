// Closed receipt of the explicit Sound tile preview. 'played' means the page audio
// player accepted the cue, not proof that a speaker made an audible sound.
export function isSoundPreviewResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3 ||
      !['cue', 'outcome', 'reason'].every(key => Object.hasOwn(value, key)) || !['chime', 'hop'].includes(value.cue)) return false;
  switch (value.outcome) {
    case 'played': return value.reason === 'scheduled';
    case 'muted': return ['disabled', 'quiet-hours'].includes(value.reason);
    case 'blocked': return ['focus', 'cooldown', 'audio-unavailable'].includes(value.reason);
    case 'awaiting-user': return value.reason === 'audio-activation';
    default: return false;
  }
}
