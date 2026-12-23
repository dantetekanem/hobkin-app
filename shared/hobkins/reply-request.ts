/** The reply button’s exact request. A shipping offer is not direct Git authority. */
export function replyRequestText(words: string, shipping: boolean, turn: number) {
  return shipping ? `${words} for only the task edits in the Files changed summary of turn ${turn}. Verify the project, branch, remote, and exact edits still match that task. Exclude unrelated staged and unstaged changes and outgoing commits. If you cannot isolate them, stop. Do not force-push, merge, or deploy.${words === 'Update Pull Request' ? ' Update only the existing pull request; do not open another.' : ''}` : words
}
