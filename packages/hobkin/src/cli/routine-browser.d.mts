export interface RoutineBrowserGrant {
  readonly run: string;
  readonly origins: readonly string[];
  readonly signal: AbortSignal;
}

export function routineBrowserForAgent(app: unknown, agent: string): RoutineBrowserGrant | undefined;
export function routineBrowserForToken(app: unknown, token: string): RoutineBrowserGrant | undefined;
