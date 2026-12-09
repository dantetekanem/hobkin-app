export function experimentRequest(text: unknown, isAbsolutePath?: (path: string) => boolean): { project: string; task: string; worktree?: string } | null;
