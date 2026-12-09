export type ExperimentStartAction = { kind:'chat-window'; op:'experiment-handoff'; target:string; fromRun:string; project:string; task:string; worktree?:string };
export type ExperimentReceipt = { fromRun:string; project:string; cwd:string; revision:string };
export function experimentGoal(v:unknown):v is string;
export function isExperimentStartAction(v:unknown):v is ExperimentStartAction;
export function isExperimentReceipt(v:unknown):v is ExperimentReceipt;
export function matchesExperimentReceipt(action:unknown, receipt:unknown): boolean;
