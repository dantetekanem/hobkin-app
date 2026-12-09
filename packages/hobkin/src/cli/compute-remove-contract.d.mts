export type ComputeRemoveAction = { kind: 'compute-remove'; op: 'open' | 'cancel'; name: string; pairing: string };
export type ComputeRemoveReceipt = { status: 'awaiting-user' | 'cancelled'; name: string; pairing: string };
export type ComputeRemoveView = { screen: 'settings'; revision: number; visible: true; focus: null; overlay: null; selection: null; computeRemove: ComputeRemoveReceipt };
export function isComputeRemoveAction(a: unknown): a is ComputeRemoveAction;
export function parseComputeRemove(args: string[]): { action: ComputeRemoveAction; json: boolean };
export function isComputeRemoveView(v: unknown): v is ComputeRemoveView;
export function matchesComputeRemove(a: unknown, v: unknown): v is ComputeRemoveView;
