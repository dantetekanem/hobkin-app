import { pullOfReview } from './ids.ts'

/** These errors also travel as plain text to clients that cannot show an inline remedy. */
export const GITHUB_SETUP = {
  missing: 'GitHub CLI is missing. Install it in Settings → Privacy & System → Check this Mac.',
  'signed-out': 'Sign in to GitHub in Settings → Privacy & System → Check this Mac.',
} as const
export type GitHubProblem = keyof typeof GITHUB_SETUP

/** Describe the failure in the past tense: setup never retries a review by itself. */
export function githubFailureLine(problem: GitHubProblem, retry: string): string {
  const why = problem === 'missing' ? 'GitHub CLI was missing.' : 'GitHub required sign-in.'
  return `${why} After setup, select ${retry}.`
}

/** Failed builds persist across updates. Only recognize our own errors, never arbitrary output from a repository. */
export function githubProblem(id: string, error: string | null, pr?: string | null): GitHubProblem | undefined {
  if (!error) return
  const pull = pullOfReview(id, pr)
  if (!pull || pull.host) return
  switch (error) {
    case GITHUB_SETUP.missing:
    case 'gh is not installed, so GitHub cannot be read. Install it with `brew install gh`.':
      return 'missing'
    case GITHUB_SETUP['signed-out']:
    case 'gh is not signed in. Run `gh auth login` in Terminal.':
      return 'signed-out'
  }
}
