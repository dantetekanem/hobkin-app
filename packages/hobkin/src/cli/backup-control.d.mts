export const BACKUP_CONTROL_HELP: string
export function validBackupRequest(value: unknown): boolean
export function parseBackupControl(words: string[]): object
export function runBackupControl(root: string, words: string[], options?: { env?: NodeJS.ProcessEnv }): Promise<string>
