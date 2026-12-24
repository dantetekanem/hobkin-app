export function supportsReadOnly(route: { engine: string; model: string; effort: string }): boolean;
export function readonlyAnswer(turn: {
  engine: 'pi' | 'claude';
  model: string;
  effort: string;
  system: string;
  prompt: string;
  signal: AbortSignal;
}): Promise<{ text: string; model: string; effort: string }>;
