// Shared display-only instructions; nothing here invokes Git, gh, or a shell.
const PLAIN_WORD = /^[\w./@%+=:,-]+$/;
const shellWord = word => PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
export function firstStepOf({ branch, pr }) {
  if (pr) return { kind: 'pr', commands: [`gh pr checkout ${/\/pull\/(\d+)/.exec(pr)?.[1] ?? shellWord(pr)}`] };
  if (branch) return { kind: 'branch', commands: ['git fetch', `git switch ${shellWord(branch)}`] };
  return { kind: 'none', commands: [] };
}
