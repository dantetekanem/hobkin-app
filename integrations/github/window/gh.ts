import type { GitHubConnection } from '../protocol.ts'

/** What it takes to connect, while gh is not signed in. */
export const GH_SETUP: Record<Exclude<GitHubConnection, 'connected'>, string> = {
  missing: 'Hobkin can install GitHub CLI for you. Then sign in to see your pull requests and issues.',
  'signed-out': 'Sign in through GitHub CLI to see your pull requests and issues.',
  unknown: 'Hobkin is checking your GitHub sign-in.',
}

/** How gh stands. GitHub connects through gh, with the login gh already has (024-github). */
export interface GhLink {
  connection: GitHubConnection
  login: string | null
}

/** How gh stands, in a few words, for GitHub's card. */
export function ghLine({ connection, login }: GhLink): string {
  switch (connection) {
    case 'connected':
      return `Signed in as @${login ?? 'unknown'} through gh`
    case 'signed-out':
      return 'GitHub CLI is signed out'
    case 'missing':
      return 'GitHub CLI is missing'
    case 'unknown':
      return 'Looking at gh'
  }
}
