import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseProject, readItems, readMode, updateItem } from 'hobkin/src/cli/work/store.mjs'
import { addIssue } from 'hobkin/src/cli/work/issues.mjs'
import { IntegrationHost } from '#host/integration-host.ts'
import { runCommand } from '#host/commands.ts'
import { workReader } from '#host/work-items.ts'
import type { GhCall } from '#host/review/gh.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import type { GitHubIssue, GitHubPull, GitHubState } from '../protocol.ts'
import manifest from '../integration.ts'
import githubPart from '../host.ts'

export const ALPHA = 'fixture-org/alpha', BETA = 'fixture-org/beta'
export const HEAD_A = 'a'.repeat(40), HEAD_B = 'b'.repeat(40), HEAD_NEW = 'c'.repeat(40)
const when = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
const pull = (repo: string, number: number, minute: number, head: string, baseBranch = 'main', headBranch = 'topic'): GitHubPull => ({
  repo, number, title: 'Twin pull', url: `https://github.com/${repo}/pull/${number}`, updatedAt: when(minute), labels: [], draft: false,
  author: 'fixture-account', review: 'waiting', checks: 'passing', head, baseBranch, headBranch,
})
const issue = (repo: string, minute: number): GitHubIssue => ({ repo, number: 7, title: 'Twin issue', url: `https://github.com/${repo}/issues/7`, updatedAt: when(minute), labels: ['bug'], assigned: true, authored: false })

/** Disposable real bundled part. Only the source, OS handoff and work execution are fake. No credentials, remote calls or workers. */
export async function journeyFixture() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'github-public-journey-')))
  const root = join(directory, 'home')
  mkdirSync(root)
  const init = (name: string, repo: string): WorkProject => {
    const folder = join(directory, name)
    mkdirSync(folder)
    const env = { HOME: directory, XDG_CONFIG_HOME: directory, PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
    execFileSync('git', ['init', '-q', folder], { env })
    execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', `https://github.com/${repo}.git`], { env })
    const { slug } = chooseProject(root, folder, 'important')
    return { slug, name, repo, state: 'chosen', priority: 'P2', prMode: 'off', level: 'important', paused: false, open: 0, prs: 0, branches: 0, left: 0, unmerged: 0, nextLookAt: null, lookError: null }
  }
  const alpha = init('alpha', ALPHA), beta = init('beta', BETA)
  // The runtime sends WorkStatus with plan, paths and waiting rows, not desktop WorkState.
  let work = { enabled: false, projects: [alpha, beta].map(({repo, ...project}) => ({ ...project, path: join(directory, project.name) })), plan: [], queued: 0 }
  const readWork = workReader(() => root)
  const lists = {
    reviews: [pull(BETA, 7, 60, HEAD_B), pull(ALPHA, 8, 50, 'd'.repeat(40), 'topic', 'child'), pull(ALPHA, 7, 10, HEAD_A)],
    pulls: [pull(BETA, 9, 40, 'e'.repeat(40), 'topic', 'child')],
    issues: [issue(BETA, 50), issue(ALPHA, 10)],
    more: { reviews: true, pulls: false, issues: false },
  }
  let login = 'fixture-account', reads = 0, reviewStarts = 0
  const closed = new Set<string>(), ghCalls: string[][] = [], workCalls: unknown[][] = []
  const gh: GhCall = async args => {
    ghCalls.push([...args])
    const repo = args[4]
    assert.ok(repo === ALPHA || repo === BETA, 'stub refuses any non-fixture repository')
    assert.deepEqual(args.slice(0, 1), ['issue'])
    assert.deepEqual(args.slice(2, 4), ['7', '--repo'])
    if (args[1] === 'view') {
      assert.deepEqual(args.slice(5), ['--json', 'number,title,body,url,labels'])
      return { kind: 'done', stdout: JSON.stringify({ ...issue(repo, 10), body: 'Disposable issue fixture', labels: [{ name: 'bug' }] }) }
    }
    assert.equal(args[1], 'close')
    assert.deepEqual(args.slice(5, 6), ['--reason'])
    assert.ok(['completed', 'not planned'].includes(args[6]!))
    closed.add(repo)
    return { kind: 'done', stdout: '' }
  }
  const owner = await IntegrationHost.load({
    integrations: [{ folder: 'github', manifest, host: githubPart }], live: false,
    dataRoot: () => root, pauseDataRoot: root, connected: () => false, changed: () => {}, snapshotWork: () => work, snapshotWorkView: () => readWork({ work, waiting: { branches: [] } }),
    integrationOptions: { github: { source: { sample: false, read: async () => {
      reads++
      return { found: 'connected', login, lists: { ...structuredClone(lists), issues: lists.issues.filter(row => !closed.has(row.repo)) }, note: null }
    } } } },
    gh,
    reviews: { list: () => ({ reviews: [] }), status: id => ({ id, state: 'idle', phase: null, head: null, stale: false, preparedAt: null, error: null, storyBy: null }), prepare: () => { reviewStarts++; throw Error('Unexpected review start') }, stop: () => { throw Error('Unexpected review stop') } },
    hobkin: () => ({ refresh: async () => {}, workAction: async (action, slug, value) => {
      workCalls.push([action, slug, value])
      assert.ok(slug === alpha.slug || slug === beta.slug, 'fixture project only')
      try {
        if (action === 'issue') {
          const input = value as Parameters<typeof addIssue>[2]
          assert.ok(input.repo === ALPHA || input.repo === BETA)
          assert.equal(input.number, 7)
          return addIssue(root, slug, input)
        }
        if (action === 'decline') {
          assert.equal(typeof value, 'string')
          updateItem(root, slug, value as string, { state: 'declined' })
          return { message: 'Declined fixture work.' }
        }
        throw Error(`Unexpected work action: ${action}`)
      } finally { work = { ...work } }
    } }),
  })
  const command = (name: string, args: unknown = {}) => runCommand(owner.handlers(), name, args, owner.hooks('window'))
  const refresh = async () => { const result = await command('github.refresh'); assert.ok(result.ok); return state() }
  const state = () => owner.slices().github as GitHubState
  const items = () => ({ alpha: readItems(root, alpha.slug), beta: readItems(root, beta.slug) })
  return { directory, root, owner, alpha, beta, command, refresh, state, items, work: () => work, lists, ghCalls, workCalls, closed,
    reads: () => reads, reviewStarts: () => reviewStarts, enabled: () => readMode(root).enabled,
    replaceHead: () => { lists.reviews = lists.reviews.map(row => row.repo === ALPHA && row.number === 7 ? { ...row, head: HEAD_NEW } : row) },
    replaceIdentity: () => { login = 'replacement-fixture-account' },
    finishBeta: () => { const [item] = readItems(root, beta.slug); updateItem(root, beta.slug, item.id, { state: 'done' }); work = { ...work } },
    close: () => { owner.close(); rmSync(directory, { recursive: true, force: true }) },
  }
}
