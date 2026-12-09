export type SoundPreviewResult = { cue: 'chime' | 'hop' } & (
  | { outcome: 'played'; reason: 'scheduled' }
  | { outcome: 'muted'; reason: 'disabled' | 'quiet-hours' }
  | { outcome: 'blocked'; reason: 'focus' | 'cooldown' | 'audio-unavailable' }
  | { outcome: 'awaiting-user'; reason: 'audio-activation' }
);
export function isSoundPreviewResult(value: unknown): value is SoundPreviewResult;
