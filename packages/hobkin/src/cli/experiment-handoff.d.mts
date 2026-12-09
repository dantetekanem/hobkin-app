export function experimentRequest(text: unknown): { project: string; task: string; worktree?: string } | null;
export function experimentCheckout(root:string, home:string, selected:{project:string; worktree?:string}): {cwd:string; revision:string; pin:string};
