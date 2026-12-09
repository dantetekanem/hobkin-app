export interface FirstStep { kind: 'pr' | 'branch' | 'none'; commands: string[] }
export function firstStepOf(change: { branch: string | null; pr: string | null }): FirstStep;
