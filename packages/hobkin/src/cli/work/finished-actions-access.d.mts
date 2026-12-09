export const finishedActions: readonly string[];
export interface FinishedActionRequest {
  v: 1; action: string; project: string; item: string; head: string; preview: boolean; generation?: string; note?: string;
}
export function validFinishedAction(request: unknown): request is FinishedActionRequest;
export function parseFinishedAction(args: string[]): { request: FinishedActionRequest; previewOnly: boolean };
export function finishedActionAccess(args: string[], ctx: { home: string; request(path: string, request: FinishedActionRequest): Promise<unknown> }): Promise<unknown>;
export function finishedActionHandoff(request: FinishedActionRequest, version: string, expires: number, home: string): string;
