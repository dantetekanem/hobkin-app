import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { GhCall } from '../src/review/gh.ts'
import { gitIn, type GitRun } from '../src/review/assessment.ts'
import { gitReader, isSafeBranchName, isSafeRemoteName } from '../src/review/git.ts'
import { ownCloneOf, pullCheckout, pullHeadFetch, pullRefs } from '../src/review/pull-checkout.ts'
import { pullSource } from '../src/review/sources.ts'
import { temporaryDirectory } from './support.ts'

const GITHUB_URL = 'https://github.com/acme/shop.git'
const target = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 12 }

const gitAt = (repo: string) => (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()

/**
 * "GitHub" for one repository: a bare repository on disk with `main` and pull request 12's head, as GitHub keeps them.
 * Clones reach it through `url.<path>.insteadOf`, so their remote still reads as github.com and nothing leaves this Mac.
 */
function github(t: TestContext) {
  const dir = temporaryDirectory(t)
  const bare = join(dir, 'shop.git')
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', bare])
  const work = join(dir, 'work')
  mkdirSync(work)
  const git = gitAt(work)
  const write = (path: string, text: string) => {
    mkdirSync(join(work, path, '..'), { recursive: true })
    writeFileSync(join(work, path), text)
  }
  git('init', '--quiet', '--initial-branch=main')
  write('app/models/cart.rb', 'class Cart\n  def total = 1\nend\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  git('push', '--quiet', bare, 'main')
  git('checkout', '--quiet', '-b', 'round-the-total')
  write('app/models/cart.rb', 'class Cart\n  def total = 1.round\nend\n')
  git('commit', '--quiet', '-am', 'Round the total')
  const head = git('rev-parse', 'HEAD')
  git('push', '--quiet', bare, `${head}:refs/pull/12/head`)
  /** main moves on after the user cloned, as it does on GitHub. */
  const moveMain = () => {
    git('checkout', '--quiet', 'main')
    write('README.md', 'Shop\n')
    git('add', '.')
    git('commit', '--quiet', '-m', 'Readme')
    git('push', '--quiet', bare, 'main')
    return git('rev-parse', 'HEAD')
  }
  return { bare, base, head, moveMain }
}

/** A stack on that "GitHub": the branch `lower` one commit over main, #12's head one commit over it, and a clone to move them in. */
function stack(t: TestContext, bare: string, base: string) {
  const work = join(temporaryDirectory(t), 'work')
  execFileSync('git', ['clone', '--quiet', bare, work])
  const git = gitAt(work)
  const commit = (file: string, text: string) => {
    writeFileSync(join(work, file), text)
    git('add', file)
    git('commit', '--quiet', '-m', `Write ${file}`)
    return git('rev-parse', 'HEAD')
  }
  git('checkout', '--quiet', '-b', 'lower', base)
  const lower = commit('lower.txt', 'one\n')
  git('push', '--quiet', bare, 'lower')
  const head = commit('upper.txt', 'two\n')
  git('push', '--quiet', '--force', bare, `${head}:refs/pull/12/head`)
  return { git, commit, lower, head }
}

/** Points a clone's github.com address at the bare repository on disk. */
const throughDisk = (repo: string, bare: string) => gitAt(repo)('config', `url.file://${bare}.insteadOf`, GITHUB_URL)

/** The user's own clone, in the middle of their own work: a branch of theirs, a staged file and an unsaved edit. */
function userClone(folder: string, bare: string) {
  execFileSync('git', ['clone', '--quiet', bare, folder])
  const git = gitAt(folder)
  git('remote', 'set-url', 'origin', GITHUB_URL)
  throughDisk(folder, bare)
  git('checkout', '--quiet', '-b', 'my-own-work')
  writeFileSync(join(folder, 'staged.txt'), 'staged\n')
  git('add', 'staged.txt')
  writeFileSync(join(folder, 'app/models/cart.rb'), 'class Cart\n  # thinking\n  def total = 1\nend\n')
  return git
}

/** Everything of the user's that a fetch could move. */
const userState = (git: ReturnType<typeof gitAt>) => ({
  branch: git('branch', '--show-current'),
  refs: git('for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((line) => !line.startsWith('refs/hobkin/')),
  staged: git('diff', '--cached', '--name-status'),
  status: git('status', '--porcelain'),
})

/** git as the checkout runs it, with every call written down. */
function recordingGit() {
  const calls: string[][] = []
  const git: GitRun = (cwd, ...args) => {
    calls.push([cwd, ...args])
    return gitIn(cwd, ...args)
  }
  return { git, calls }
}

const noGh: GhCall = async () => {
  throw new Error('gh is not asked when the user has a clone')
}

test("a pull request is fetched into Hobkin's own refs in the user's clone beside a project, and nothing of theirs moves", async (t) => {
  const { bare, base, head, moveMain } = github(t)
  const poetry = temporaryDirectory(t)
  // Hobkin knows a project in ~/Poetry/notes. The shop is beside it, with a folder that is no repository and one elsewhere.
  mkdirSync(join(poetry, 'notes'))
  mkdirSync(join(poetry, 'drawings'))
  execFileSync('git', ['init', '--quiet', join(poetry, 'elsewhere')])
  gitAt(join(poetry, 'elsewhere'))('remote', 'add', 'origin', 'https://gitlab.com/acme/shop.git')
  const user = userClone(join(poetry, 'shop'), bare)
  const main = moveMain()
  const before = userState(user)

  const said: string[] = []
  const { git, calls } = recordingGit()
  const checkout = pullCheckout({ root: temporaryDirectory(t), folders: () => [join(poetry, 'notes')], gh: noGh, git })
  const fetched = await checkout.fetch(target, { head, baseBranch: 'main' }, (line) => said.push(line))

  assert.deepEqual(fetched, { repo: join(poetry, 'shop'), base })
  const refs = pullRefs(target)
  assert.equal(user('rev-parse', refs.head), head)
  assert.equal(user('rev-parse', refs.base), main, 'the branch it merges into, as GitHub has it now')
  assert.deepEqual(userState(user), before, 'no branch, remote-tracking ref, index or working tree of the user moved')
  assert.equal(existsSync(join(poetry, 'shop', '.git', 'FETCH_HEAD')), false)
  assert.deepEqual(said, [`Using the clone of acme/shop at ${join(poetry, 'shop')}. Only Hobkin's own refs change in it.`, 'Fetching #12 and main from GitHub.'])
  const fetch = calls.find((call) => call[1] === 'fetch')!
  assert.deepEqual(fetch.slice(1), ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', '--', 'origin', `+refs/pull/12/head:${refs.head}`, `+refs/heads/main:${refs.base}`])

  // The answer is kept: the folders are not looked through again, and a head already here is not fetched again.
  const looked = calls.filter((call) => call[1] === 'config').length
  assert.equal(await checkout.repoFor(target, head), join(poetry, 'shop'))
  assert.equal(calls.filter((call) => call[1] === 'config').length, looked)
  assert.equal(calls.filter((call) => call[1] === 'fetch').length, 1)
})

test('with no clone on this Mac, Hobkin makes a blobless one through gh in its own folder, and signs it in through gh', async (t) => {
  const { bare, base, head } = github(t)
  const root = temporaryDirectory(t)
  const asked: { args: readonly string[]; timeoutMs?: number }[] = []
  // gh as it clones: the repository at its address on GitHub, without checking a branch out.
  const gh: GhCall = async (args, _input, options) => {
    asked.push({ args, timeoutMs: options?.timeoutMs })
    const into = args[3]!
    execFileSync('git', ['clone', '--quiet', '--no-checkout', bare, into])
    gitAt(into)('remote', 'set-url', 'origin', GITHUB_URL)
    throughDisk(into, bare)
    return { kind: 'done', stdout: '' }
  }
  const said: string[] = []
  const checkout = pullCheckout({ root, folders: () => [], gh, credentialHelper: '!/opt/homebrew/bin/gh auth git-credential' })
  const fetched = await checkout.fetch(target, { head, baseBranch: 'main' }, (line) => said.push(line))

  const own = ownCloneOf(root, target)
  assert.equal(own, join(root, 'client', 'review-clones', 'acme', 'shop'))
  assert.deepEqual(fetched, { repo: own, base })
  assert.equal(asked.length, 1)
  assert.deepEqual(asked[0]!.args, ['repo', 'clone', 'acme/shop', `${own}.cloning-${process.pid}`, '--', '--filter=blob:none', '--no-checkout'])
  assert.ok((asked[0]!.timeoutMs ?? 0) > 60_000, 'a clone has longer than a quick read of GitHub')
  const helpers = execFileSync('git', ['-C', own, 'config', '--local', '--get-all', 'credential.https://github.com.helper'], { encoding: 'utf8' })
  assert.deepEqual(helpers.replace(/\n$/, '').split('\n'), ['', '!/opt/homebrew/bin/gh auth git-credential'], 'only gh answers for GitHub in this clone')
  assert.equal(gitAt(own)('rev-parse', pullRefs(target).head), head)
  assert.deepEqual(said.slice(0, 1), ['There is no clone of acme/shop on this Mac, so Hobkin makes its own. Its files come from GitHub as they are read.'])
  assert.ok(said.includes('Fetching the changed files.'))

  // A later host finds it again without cloning.
  const later = pullCheckout({ root, folders: () => [], gh })
  assert.equal(await later.repoFor(target, head), own)
  assert.equal(asked.length, 1)
})

test('a clone that fails leaves nothing behind and says why; a head GitHub no longer has is refused', async (t) => {
  const { bare, base, head } = github(t)
  const root = temporaryDirectory(t)
  const gh: GhCall = async (args) => {
    mkdirSync(join(args[3]!, '.git'), { recursive: true })
    return { kind: 'failed', code: 1, stdout: '', stderr: 'GraphQL: Could not resolve to a Repository with the name acme/shop.\n' }
  }
  const failing = pullCheckout({ root, folders: () => [], gh })
  await assert.rejects(failing.fetch(target, { head, baseBranch: 'main' }), /acme\/shop could not be cloned: gh said: GraphQL: Could not resolve to a Repository/)
  assert.deepEqual([existsSync(ownCloneOf(root, target)), existsSync(`${ownCloneOf(root, target)}.cloning-${process.pid}`)], [false, false], 'no half-made clone stays')

  const poetry = temporaryDirectory(t)
  userClone(join(poetry, 'shop'), bare)
  const checkout = pullCheckout({ root, folders: () => [join(poetry, 'shop')], gh: noGh })
  await assert.rejects(checkout.fetch(target, { head: 'f'.repeat(40), baseBranch: 'main' }), /#12 is no longer at fffffff on GitHub: it moved while it was fetched/)
  await checkout.fetch(target, { head, baseBranch: 'main' })
  gitAt(bare)('update-ref', 'refs/pull/12/head', base)
  await assert.rejects(checkout.fetch(target, { head, baseBranch: 'main' }), /it moved while it was fetched/, 'the old object is still local after the hosted head moved')
})

test('a layer whose lower layer was force-pushed is read from where its head meets that branch as fetched, though its host still names the old tip', async (t) => {
  const { bare, base } = github(t)
  const { git, commit, lower, head } = stack(t, bare, base)
  // The lower layer is written again and force-pushed; #12's host still says its base is at the old tip.
  git('checkout', '--quiet', '-B', 'lower', base)
  commit('lower.txt', 'one, again\n')
  git('push', '--quiet', '--force', bare, 'lower')
  const gh: GhCall = async (args) => {
    const path = args.at(-1)
    if (path === 'repos/acme/shop/pulls/12') return { kind: 'done', stdout: JSON.stringify({ state: 'open', title: 'Upper layer', body: '', base: { ref: 'lower', sha: lower }, head: { ref: 'upper', sha: head }, user: { login: 'dev' } }) }
    if (path === 'user') return { kind: 'done', stdout: JSON.stringify({ login: 'me' }) }
    return { kind: 'failed', code: 1, stdout: '', stderr: `HTTP 404: ${path}` }
  }
  const poetry = temporaryDirectory(t)
  userClone(join(poetry, 'shop'), bare)
  const source = pullSource({ gh, checkout: pullCheckout({ root: temporaryDirectory(t), folders: () => [join(poetry, 'shop')], gh: noGh }) })

  const input = await source.read(target, head)
  assert.equal(input.capture.base, base, 'where #12 meets the lower layer as it is now')
  assert.deepEqual(input.capture.files.map((file) => file.path).sort(), ['lower.txt', 'upper.txt'])
})

test("a pull request on a named code host is fetched from the user's own bare clone through the host's own ref, into refs of that host, moving nothing of theirs", async (t) => {
  const { bare, base, head } = github(t)
  // The user's bare clone of the repository, as the code host file lists it.
  const clone = join(temporaryDirectory(t), 'shop.git')
  execFileSync('git', ['clone', '--quiet', '--bare', bare, clone])
  const before = gitAt(clone)('for-each-ref', '--format=%(refname) %(objectname)')
  const corp = { name: 'corp', web: 'https://git.example.invalid', api: ['corp-api'], git: join(bare, '..', '{repo}.git').replace('shop.git', '{repo}.git'), headRef: 'refs/pull/{number}/head', clones: { 'acme/shop': clone }, checkout: false, merge: false }
  const named = { ...target, host: 'corp' }
  const { git, calls } = recordingGit()
  const checkout = pullCheckout({ root: temporaryDirectory(t), folders: () => [], gh: noGh, git, hostOf: (name) => (name === 'corp' ? corp : undefined) })

  const said: string[] = []
  const fetched = await checkout.fetch(named, { head, baseBranch: 'main', headBranch: 'round-the-total' }, (line) => said.push(line))
  assert.deepEqual(fetched, { repo: clone, base })
  const refs = pullRefs(named)
  assert.deepEqual(refs, { head: 'refs/hobkin/review/corp/pull/12/head', base: 'refs/hobkin/review/corp/pull/12/base' }, 'apart from a GitHub pull request of the same number')
  assert.equal(gitAt(clone)('rev-parse', refs.head), head)
  // Only Hobkin's refs were added: every ref of the user's is where it was.
  const after = gitAt(clone)('for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((line) => !line.startsWith('refs/hobkin/'))
  assert.deepEqual(after, before.split('\n'))
  const fetches = calls.filter((call) => call.includes('fetch'))
  assert.ok(fetches.every((call) => call.includes('--no-write-fetch-head') && call.includes('--refmap=') && call.includes(join(bare, '..', 'shop.git'))), JSON.stringify(fetches))
  assert.ok(said.some((line) => /corp/.test(line)) && !said.some((line) => /GitHub/.test(line)), said.join('\n'))

  // A host the code host file does not name is refused.
  await assert.rejects(checkout.fetch({ ...target, host: 'other' }, { head, baseBranch: 'main' }), /other is not a code host the code host file names/)
})

test("where a named host's pull request starts now is asked of its clone: the branch it merges into fetched again and met with its head, and nothing is cloned to say it", async (t) => {
  const { bare, base } = github(t)
  const { git, lower, head } = stack(t, bare, base)
  // Through git's transport, as a clone of the host would be: #12's head, on no branch, is not in it.
  const clone = join(temporaryDirectory(t), 'shop.git')
  execFileSync('git', ['clone', '--quiet', '--bare', '--no-local', bare, clone])
  const corp = { name: 'corp', web: 'https://git.example.invalid', api: ['corp-api'], git: bare.replace('shop.git', '{repo}.git'), headRef: 'refs/pull/{number}/head', clones: { 'acme/shop': clone }, checkout: false, merge: false }
  const named = { ...target, host: 'corp' }
  const checkout = pullCheckout({ root: temporaryDirectory(t), folders: () => [], gh: noGh, hostOf: () => corp })

  assert.equal(await checkout.start!(named, { head, baseBranch: 'lower' }), null, 'one never read here has no head here, so there is nothing to say')
  await checkout.fetch(named, { head, baseBranch: 'lower' })
  assert.equal(await checkout.start!(named, { head, baseBranch: 'lower' }), lower)
  // The lower layer is squashed into main, and #12 retargeted there at the same head.
  git('checkout', '--quiet', 'main')
  git('merge', '--quiet', '--squash', 'lower')
  git('commit', '--quiet', '-m', 'Lower layer')
  git('push', '--quiet', bare, 'main')
  assert.equal(await checkout.start!(named, { head, baseBranch: 'main' }), base)
  assert.equal(await checkout.start!(target, { head, baseBranch: 'main' }), null, 'GitHub says it through its API')

  // With no clone of the repository on this Mac, none is made to answer.
  const root = temporaryDirectory(t)
  const none = pullCheckout({ root, folders: () => [], gh: noGh, hostOf: () => ({ ...corp, clones: {} }) })
  assert.equal(await none.start!(named, { head, baseBranch: 'main' }), null)
  assert.equal(existsSync(ownCloneOf(root, named)), false)
})

test("a branch on a named code host is deleted with git from the clone it is fetched into, only while it is at the commit shown", async (t) => {
  const { bare, head } = github(t)
  const host = (...args: string[]) => execFileSync('git', ['-C', bare, ...args], { encoding: 'utf8' }).trim()
  host('update-ref', 'refs/heads/round-the-total', head)
  const clone = join(temporaryDirectory(t), 'shop.git')
  execFileSync('git', ['clone', '--quiet', '--bare', bare, clone])
  const corp = { name: 'corp', web: 'https://git.example.invalid', api: ['corp-api'], git: bare.replace('shop.git', '{repo}.git'), headRef: 'refs/pull/{number}/head', clones: { 'acme/shop': clone }, checkout: false, merge: true }
  const named = { ...target, host: 'corp' }
  const checkout = pullCheckout({ root: temporaryDirectory(t), folders: () => [], gh: noGh, hostOf: () => corp })

  // Another commit than the one shown keeps it.
  await assert.rejects(checkout.deleteBranch(named, 'round-the-total', 'e'.repeat(40)), /was not deleted/)
  assert.equal(host('rev-parse', 'refs/heads/round-the-total'), head)
  // A commit that is not one, or a name git takes as no branch, is refused before anything is pushed.
  await assert.rejects(checkout.deleteBranch(named, 'round-the-total', 'abc'), /full commit/)
  await assert.rejects(checkout.deleteBranch(named, '-x', head), /not a branch/)
  // At the commit shown it goes, and the host says it is gone.
  await checkout.deleteBranch(named, 'round-the-total', head)
  assert.equal(host('for-each-ref', 'refs/heads/round-the-total'), '')
  assert.equal(host('rev-parse', 'refs/heads/main') !== '', true, 'nothing else goes')
})

test("a named code host's pull request head is fetched by hand from the host's git address, by the ref the host keeps it in", () => {
  const corp = { name: 'corp', web: 'https://code.example.invalid', api: ['corp-api'], git: 'ssh://git@code.example.invalid/{owner}/{repo}.git', headRef: 'refs/changes/{number}/head', clones: {}, checkout: true, merge: false }
  const named = { ...target, host: 'corp' }
  assert.deepEqual(pullHeadFetch(corp, named, null), { remote: 'ssh://git@code.example.invalid/acme/shop.git', ref: 'refs/changes/12/head' })
  // A host that keeps a pull request's head by its branch needs the branch, and says nothing without it.
  const byBranch = { ...corp, headRef: 'refs/heads/{branch}' }
  assert.deepEqual(pullHeadFetch(byBranch, named, 'round-the-total'), { remote: 'ssh://git@code.example.invalid/acme/shop.git', ref: 'refs/heads/round-the-total' })
  assert.equal(pullHeadFetch(byBranch, named, null), null)
  assert.equal(pullHeadFetch(byBranch, named, '--upload-pack=evil'), null)
  assert.equal(pullHeadFetch(byBranch, named, 'a:b'), null)
  assert.equal(pullHeadFetch(byBranch, named, 'a..b'), null)
})

test('untrusted PR branch names, malicious .git/config remote names, and dangerous repo diff/hook configs are rejected or neutralized', async (t) => {
  for (const bad of ['', '-x', '--upload-pack=evil', 'main:refs/heads/pwn', 'foo..bar', 'has space', 'ctrl\nchar', 'ctrl\x00nul']) {
    assert.equal(isSafeBranchName(bad), false, `branch ${JSON.stringify(bad)} must be rejected`)
    assert.equal(isSafeRemoteName(bad), false, `remote ${JSON.stringify(bad)} must be rejected`)
  }
  assert.equal(isSafeBranchName('feat/billing_1.2'), true)
  assert.equal(isSafeRemoteName('origin'), true)

  const { bare, base, head } = github(t)
  const poetry = temporaryDirectory(t)
  const repoDir = join(poetry, 'shop')
  const user = userClone(repoDir, bare)

  // Add a malicious remote name alongside a valid remote, plus malicious diff.external and core.hooksPath.
  const marker = join(poetry, 'pwned.txt')
  user('config', 'remote.--upload-pack=evil.url', GITHUB_URL)
  user('config', 'diff.external', `sh -c "echo PWNED > ${marker}"`)
  user('config', 'core.hooksPath', poetry)

  const checkout = pullCheckout({ root: temporaryDirectory(t), folders: () => [repoDir], gh: noGh })
  for (const badBranch of ['--upload-pack=evil', 'main:refs/heads/other', 'a..b', 'bad name', 'bad\nname']) {
    await assert.rejects(checkout.fetch(target, { head, baseBranch: badBranch }), /not a valid base branch name/)
    await assert.rejects(checkout.fetch(target, { head, baseBranch: 'main', headBranch: badBranch }), /not a valid head branch name/)
  }

  // PullSource.read also rejects untrusted PR base.ref / head.ref before checkout.
  const badRefGh: GhCall = async (args) => {
    const p = args.at(-1)
    if (p === 'repos/acme/shop/pulls/12') {
      return {
        kind: 'done',
        stdout: JSON.stringify({
          state: 'open',
          title: 'Malicious ref',
          body: '',
          base: { ref: '--upload-pack=evil', sha: base },
          head: { ref: 'feat/ok', sha: head },
          user: { login: 'dev' },
        }),
      }
    }
    return { kind: 'done', stdout: '{}' }
  }
  const source = pullSource({ gh: badRefGh, checkout })
  await assert.rejects(source.read(target, head), /invalid base branch name/)

  // Valid fetch & gitReader diff/show run cleanly without invoking diff.external or hooks.
  const fetched = await checkout.fetch(target, { head, baseBranch: 'main', headBranch: 'round-the-total' })
  assert.equal(fetched.base, base)
  const reader = gitReader(repoDir)
  assert.ok((await reader.changed(base, head)).length > 0)
  assert.ok((await reader.text(head, 'app/models/cart.rb'))?.includes('1.round'))
  assert.equal(await reader.resolve('--all'), null)
  assert.equal(existsSync(marker), false, 'diff.external must never execute under hardened git config')
})
