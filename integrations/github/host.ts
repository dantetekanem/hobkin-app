import type { SetupNeeds } from '#shared/protocol/setup.ts'
import type { GitHubState } from './protocol.ts'
import type { HostContext, HostPart, HostPartFactory } from '#host/integration-contract.ts'
import { GH_TIMEOUT_MS, ghSource } from './host/gh.ts'
import { GitHub, type GitHubSource } from './host/github.ts'
import { issueHandlers, issueWorkReader } from './host/issues.ts'
import { sampleGitHubSource } from './host/sample.ts'
import { githubContribution, GITHUB_CONTRIBUTIONS, type GitHubContributionId } from './host/cli-contribution.ts'
import type { OperatorCollectionQuery } from '#host/integration-contract.ts'

/**
 * GitHub's part of the host (_specs/024-github, _specs/065-integration-drops): the GitHub reader and the issue
 * commands. It reads through gh when the host has gh and shows made-up data otherwise.
 */

/** The commands whose end brings a pull request or an issue closing, so GitHub is read again once they are done. */
const READ_AFTER = ['work.change', 'work.group']

/** A page on github.com. A pull request that merged on any other code host is that host's, and leaves GitHub alone. */
const onGitHub = (url: string) => /^https:\/\/github\.com\//i.test(url)

const githubPart: HostPartFactory = (context: HostContext): HostPart => {
  const given = context.options.source as GitHubSource | undefined
  // gh runs for real only when the host was given gh.
  const { gh } = context
  const source = given ?? (gh ? ghSource((args) => gh(args, undefined, { timeoutMs: GH_TIMEOUT_MS })) : sampleGitHubSource())
  const github = new GitHub({ source, onChange: context.changed, wanted: context.connected, log: context.log })
  const issueWork = issueWorkReader(context.dataRoot)
  const state = (): GitHubState => issueWork(github.state, context.snapshotWork())
  const readCollection = (id: GitHubContributionId, query: OperatorCollectionQuery) => {
    let reviews = null, reviewError: string | null = 'AI review list unavailable.'
    try {
      if (context.reviews) {
        reviews = context.reviews.list()
        reviewError = null
      }
    } catch {
      // A missing review list does not erase the cached GitHub lists.
    }
    const work = context.snapshotWorkView?.() ?? null
    return githubContribution({ ...query, id }, state(), reviews, reviewError, work)
  }

  const handlers = issueHandlers({ app: context.hobkin, root: context.dataRoot, gh, refreshGitHub: () => github.refresh() })

  return {
    state,
    operatorCollections: Object.fromEntries(GITHUB_CONTRIBUTIONS.map(id => [id, { read: (query: OperatorCollectionQuery) => readCollection(id, query) }])),
    handlers: { 'github.refresh': () => github.refresh(), ...handlers },
    start: () => github.start(),
    close: () => github.close(),
    afterCommand: ({ name, outcome }) => {
      if (!outcome.ok) return
      if (READ_AFTER.includes(name)) github.readSoon()
      // The private sign-in and its code never enter hooks. Only a successful public check can restore the lists.
      if (name === 'setup.needs' && !source.sample && github.state.connection !== 'connected') {
        const check = outcome.value as SetupNeeds
        if (check.needs.some(need => need.id === 'gh' && need.found)) void github.refresh()
      }
    },
    onMerged: (pull) => {
      if (pull.url && !onGitHub(pull.url)) return
      if (pull.url || pull.repo) github.closed(pull)
      else github.readSoon()
    },
    pulls: () => ({ mine: github.state.pulls, waiting: github.state.reviews, sample: github.state.sample }),
  }
}

export default githubPart
