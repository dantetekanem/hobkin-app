// One budget per lookup, not per step. At most one open + one read + two recovery steps.
export const ROUTINE_PHASE_MS = 45_000;
export const ROUTINE_BACKOFF_MS = Object.freeze([60_000, 120_000]);
export const ROUTINE_LOOKUP_IDLE_MS = (2 + ROUTINE_BACKOFF_MS.length) * 2 * ROUTINE_PHASE_MS
  + ROUTINE_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0) + 60_000;

/** Only these exact shapes can recover. The host still validates every action and origin. */
export function isRoutineLookup(steps) {
  if (!Array.isArray(steps)) return false;
  if (steps.length === 1) return steps[0]?.do === 'open' || steps[0]?.do === 'read';
  return steps.length === 2 && steps[0]?.do === 'open' && steps[1]?.do === 'read';
}

/** Host and app may bundle this module separately. Only the admitting runner owns grants. */
export function routineBrowserForAgent(app, agent) {
  return app?.runner?.routineBrowserForAgent?.(agent);
}

export function routineBrowserForToken(app, token) {
  return app?.runner?.routineBrowserForToken?.(token);
}
