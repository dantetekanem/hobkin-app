export const ROUTINE_PHASE_MS: number;
export const ROUTINE_BACKOFF_MS: readonly number[];
export const ROUTINE_LOOKUP_IDLE_MS: number;
export function isRoutineLookup(steps: readonly { do: string }[]): boolean;

export interface RoutineBrowserGrant {
  readonly run: string;
  readonly origins: readonly string[];
  readonly signal: AbortSignal;
}

export function routineBrowserForAgent(app: unknown, agent: string): RoutineBrowserGrant | undefined;
export function routineBrowserForToken(app: unknown, token: string): RoutineBrowserGrant | undefined;
