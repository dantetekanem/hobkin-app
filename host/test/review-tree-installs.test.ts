import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ProgramRun } from '../../packages/change-review/src/git.ts'
import { installEnv, JS_LOCKFILES, lockfilesIn, readyInstalls, unsafeInstallConfig, type ProgramRunner } from '../src/review/tree-installs.ts'
import { temporaryDirectory } from './support.ts'

const git = async (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

/** A project with a top package and a nested one, each with its lockfile and its own install, and the review's checkout of it. */
function project(t: TestContext, change?: (tree: string) => void) {
  const root = temporaryDirectory(t)
  const repo = join(root, 'repo')
  const write = (path: string, text: string) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
  }
  write(join(repo, '.gitignore'), 'node_modules/\n')
  write(join(repo, 'package.json'), '{"name":"shop"}')
  write(join(repo, 'bun.lock'), 'lock: top 1')
  write(join(repo, 'packages/inner/package.json'), '{"name":"inner"}')
  write(join(repo, 'packages/inner/bun.lock'), 'lock: inner 1')
  execFileSync('git', ['init', '-q'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'base', '--allow-empty'], { cwd: repo })
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'project'], { cwd: repo })
  // The folder's own installs, which git ignores.
  write(join(repo, 'node_modules/left-pad/index.js'), '')
  write(join(repo, 'packages/inner/node_modules/zod/index.js'), '')
  const tree = join(root, 'tree')
  execFileSync('git', ['worktree', 'add', '-q', '--detach', tree, 'HEAD'], { cwd: repo })
  change?.(tree)
  return { repo, tree, kept: join(root, 'tree.installs.json') }
}

/** A runner that answers each command as given, and the commands it got. */
function programs(answer: (program: string, args: readonly string[]) => Partial<Extract<ProgramRun, { started: true }>> | { started: false; reason: string } = () => ({})) {
  const ran: string[] = []
  const run: ProgramRunner = async (program, args) => {
    ran.push([program.endsWith('bun') ? 'bun' : program, ...args].join(' '))
    const said = answer(program, args)
    if ('started' in said && said.started === false) return said
    return { started: true, code: 0, signal: null, timedOut: false, aborted: false, overflow: false, stdout: Buffer.from(''), stderr: Buffer.from(''), tail: '', seconds: 14, ...said } as ProgramRun
  }
  return { run, ran }
}

test('the lockfiles of a checkout are found at its top and in nested packages, never inside an install', async (t) => {
  const { tree } = project(t)
  mkdirSync(join(tree, 'node_modules/x'), { recursive: true })
  writeFileSync(join(tree, 'node_modules/x/bun.lock'), 'not a project')
  assert.deepEqual(await lockfilesIn(tree), [
    { dir: '', file: 'bun.lock' },
    { dir: 'packages/inner', file: 'bun.lock' },
  ])
})

test("a checkout whose lockfiles are the folder's borrows its installs, nested ones too, and installs nothing", async (t) => {
  const { repo, tree, kept } = project(t)
  const { run, ran } = programs()
  assert.deepEqual(await readyInstalls({ repo, tree, kept, git, run }), [])
  assert.deepEqual(ran, [])
  assert.ok(lstatSync(join(tree, 'node_modules/left-pad')).isSymbolicLink())
  assert.ok(lstatSync(join(tree, 'packages/inner/node_modules/zod')).isSymbolicLink())
  // The checkout stays the change: the links are ignored.
  assert.equal(await git(tree, 'status', '--porcelain'), '')
})

test('a change that updates a dependency gets its packages installed in the checkout, frozen, once for that lockfile', async (t) => {
  const { repo, tree, kept } = project(t, (tree) => {
    writeFileSync(join(tree, 'bun.lock'), 'lock: top 2')
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'bump'], { cwd: tree })
  })
  const { run, ran } = programs()
  const said = await readyInstalls({ repo, tree, kept, git, run })
  assert.deepEqual(ran, ['bun install --frozen-lockfile --ignore-scripts'])
  assert.deepEqual(said, ["Installed the change's packages in the review's checkout (bun install --frozen-lockfile --ignore-scripts, 14 s)."])
  // The nested package's lockfile is the folder's, so it still borrows.
  assert.ok(lstatSync(join(tree, 'packages/inner/node_modules/zod')).isSymbolicLink())

  // The same lockfile is not installed again.
  assert.deepEqual(await readyInstalls({ repo, tree, kept, git, run }), [])
  assert.equal(ran.length, 1)
})

test('an install that fails, or runs out of time, says so with its last words, and is not tried again for the same lockfile', async (t) => {
  const { repo, tree, kept } = project(t, (tree) => {
    writeFileSync(join(tree, 'bun.lock'), 'lock: top 3')
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'bump'], { cwd: tree })
  })
  const { run, ran } = programs(() => ({ code: 1, tail: 'resolving...\nerror: lockfile had changes, but lockfile is frozen' }))
  const failed = ["Installing the change's packages (bun install --frozen-lockfile --ignore-scripts) failed: resolving... error: lockfile had changes, but lockfile is frozen"]
  assert.deepEqual(await readyInstalls({ repo, tree, kept, git, run }), failed)
  // Said again for the review that needs it, and not run again.
  assert.deepEqual(await readyInstalls({ repo, tree, kept, git, run }), failed)
  assert.equal(ran.length, 1)

  const slow = project(t, (tree) => {
    writeFileSync(join(tree, 'bun.lock'), 'lock: top 4')
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'bump'], { cwd: tree })
  })
  const timing = programs(() => ({ timedOut: true, code: 143 }))
  assert.deepEqual(await readyInstalls({ ...slow, git, run: timing.run }), ["Installing the change's packages (bun install --frozen-lockfile --ignore-scripts) stopped after 5 minutes."])
})

test("an install that changes the change's lockfile has it put back, and says so", async (t) => {
  const { repo, tree, kept } = project(t, (tree) => {
    writeFileSync(join(tree, 'bun.lock'), 'lock: top 5')
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'bump'], { cwd: tree })
  })
  const { run } = programs(() => {
    writeFileSync(join(tree, 'bun.lock'), 'lock: rewritten')
    return {}
  })
  const [said] = await readyInstalls({ repo, tree, kept, git, run })
  assert.match(said!, /It changed bun\.lock, which was put back\.$/)
  assert.equal(readFileSync(join(tree, 'bun.lock'), 'utf8'), 'lock: top 5')
})

test('Gemfile.lock does not execute unsandboxed bundle during tree setup, and installEnv strips host credentials and disables lifecycle scripts', async (t) => {
  const { repo, tree, kept } = project(t, (tree) => {
    writeFileSync(join(tree, 'Gemfile'), "source 'https://rubygems.org'\n")
    writeFileSync(join(tree, 'Gemfile.lock'), 'GEM\n  specs:\n    rack (3.2.4)\n')
    execFileSync('git', ['add', '.'], { cwd: tree })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'gems'], { cwd: tree })
  })
  const { run, ran } = programs()
  assert.deepEqual(await readyInstalls({ repo, tree, kept, git, run }), [])
  assert.deepEqual(ran, [])
  assert.equal(existsSync(join(tree, 'Gemfile.lock')), true)

  const scrubbed = installEnv({
    PATH: '/usr/bin',
    HOBKIN_MCP_TOKEN: 'secret-mcp',
    HOBKIN_HOME: '/Users/someone/.hobkin',
    GH_TOKEN: 'gho_secret',
    OPENAI_API_KEY: 'sk-secret',
    SSH_AUTH_SOCK: '/tmp/ssh.sock',
    LANG: 'en_US.UTF-8',
  })
  assert.equal(scrubbed.PATH, '/usr/bin')
  assert.equal(scrubbed.LANG, 'en_US.UTF-8')
  assert.equal(scrubbed.npm_config_ignore_scripts, 'true')
  assert.equal(scrubbed.YARN_ENABLE_SCRIPTS, 'false')
  for (const key of ['HOBKIN_MCP_TOKEN', 'HOBKIN_HOME', 'GH_TOKEN', 'OPENAI_API_KEY', 'SSH_AUTH_SOCK']) {
    assert.equal(key in scrubbed, false, `${key} must be stripped from install env`)
  }
})

test('workspace symlinks inside node_modules point to the reviewed checkout tree and self-heal stale repo links', async (t) => {
  const { repo, tree, kept } = project(t, (worktree) => {
    writeFileSync(join(worktree, 'packages/inner/marker.js'), 'export const version = "reviewed-commit"\n')
    execFileSync('git', ['add', '.'], { cwd: worktree })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'tree-marker'], { cwd: worktree })
  })
  // Simulate a workspace package symlink in repo/node_modules (like Bun's `"hobkin": "link:packages/hobkin"`).
  writeFileSync(join(repo, 'packages/inner/marker.js'), 'export const version = "live-repo"\n')
  symlinkSync('../packages/inner', join(repo, 'node_modules/inner'))
  mkdirSync(join(repo, 'node_modules/.bin'), { recursive: true })
  symlinkSync('../../packages/inner/marker.js', join(repo, 'node_modules/.bin/inner-cli'))

  // Seed a stale legacy symlink inside tree/node_modules pointing at repo/node_modules/inner to prove self-healing.
  mkdirSync(join(tree, 'node_modules'), { recursive: true })
  symlinkSync(join(repo, 'node_modules/inner'), join(tree, 'node_modules/inner'))

  const { run } = programs()
  await readyInstalls({ repo, tree, kept, git, run })

  assert.equal(realpathSync(join(tree, 'node_modules/inner')), realpathSync(join(tree, 'packages/inner')))
  assert.match(readFileSync(join(tree, 'node_modules/inner/marker.js'), 'utf8'), /reviewed-commit/)
  assert.equal(realpathSync(join(tree, 'node_modules/.bin/inner-cli')), realpathSync(join(tree, 'packages/inner/marker.js')))
  assert.equal(realpathSync(join(tree, 'node_modules/left-pad')), realpathSync(join(repo, 'node_modules/left-pad')))
  assert.equal(await git(tree, 'status', '--porcelain'), '')
})

test('Rails gitignored app/assets/builds files are borrowed into the review checkout without touching tracked files', async (t) => {
  const { repo, tree, kept } = project(t)
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n/app/assets/builds/*\n!/app/assets/builds/.keep\n')
  mkdirSync(join(repo, 'app/assets/builds'), { recursive: true })
  writeFileSync(join(repo, 'app/assets/builds/.keep'), '')
  execFileSync('git', ['add', '.gitignore', 'app/assets/builds/.keep'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'rails-assets'], { cwd: repo })
  const rev = await git(repo, 'rev-parse', 'HEAD')
  await git(tree, 'checkout', '-q', rev)

  // Prebuilt assets exist only in repo's gitignored app/assets/builds (plus one unignored file that must NOT be linked).
  writeFileSync(join(repo, 'app/assets/builds/application.css'), 'body { color: #111; }\n')
  writeFileSync(join(repo, 'app/assets/builds/application.js'), 'console.log("built");\n')

  const { run } = programs()
  await readyInstalls({ repo, tree, kept, git, run })

  assert.equal(lstatSync(join(tree, 'app/assets/builds/.keep')).isSymbolicLink(), false, 'tracked .keep stays untouched')
  assert.equal(lstatSync(join(tree, 'app/assets/builds/application.css')).isSymbolicLink(), true)
  assert.equal(readlinkSync(join(tree, 'app/assets/builds/application.css')), join(repo, 'app/assets/builds/application.css'))
  assert.equal(readFileSync(join(tree, 'app/assets/builds/application.js'), 'utf8'), 'console.log("built");\n')
  assert.equal(await git(tree, 'status', '--porcelain'), '')
})

test('installEnv uses a minimal allowlist and pnpm disables pnpmfile and lifecycle scripts', () => {
  const pnpm = JS_LOCKFILES.find((entry) => entry.file === 'pnpm-lock.yaml')
  assert.ok(pnpm)
  assert.equal(pnpm.command.includes('--ignore-pnpmfile'), true)
  assert.equal(pnpm.command.includes('--config.ignore-scripts=true'), true)
  assert.equal(pnpm.command.includes('--ignore-scripts'), true)

  const env = installEnv({
    PATH: '/usr/bin',
    HOME: '/Users/dev',
    TMPDIR: '/tmp',
    USER: 'dev',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'C',
    TERM: 'xterm-256color',
    CI: 'true',
    NO_COLOR: '1',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    BUN_INSTALL: '/Users/dev/.bun',
    GITHUB_PAT: 'ghp_secret',
    DATABASE_URL: 'postgres://user:pass@host/db',
    DOCKER_AUTH_CONFIG: '{"auths":{}}',
    NODE_OPTIONS: '--require=/evil.js',
    npm_config_onload_script: '/evil.js',
    RANDOM_HOST_VAR: 'leak',
  })

  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/Users/dev',
    TMPDIR: '/tmp',
    USER: 'dev',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'C',
    TERM: 'xterm-256color',
    CI: 'true',
    NO_COLOR: '1',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    BUN_INSTALL: '/Users/dev/.bun',
    npm_config_ignore_scripts: 'true',
    YARN_ENABLE_SCRIPTS: 'false',
  })
})

test('readyInstalls refuses yarn/npm/pnpm installs when .yarnrc.yml or .npmrc configures executable hooks or plugins', async (t) => {
  const makeCase = (files: Record<string, string>) => {
    const root = temporaryDirectory(t)
    const repo = join(root, 'repo')
    const tree = join(root, 'tree')
    mkdirSync(repo, { recursive: true })
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n')
    writeFileSync(join(repo, 'package.json'), '{"name":"case"}')
    execFileSync('git', ['init', '-q'], { cwd: repo })
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: repo })
    execFileSync('git', ['worktree', 'add', '-q', '--detach', tree, 'HEAD'], { cwd: repo })
    for (const [rel, content] of Object.entries(files)) {
      const full = join(tree, rel)
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, content)
    }
    execFileSync('git', ['add', '.'], { cwd: tree })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'change'], { cwd: tree })
    return { repo, tree, kept: join(root, 'tree.installs.json') }
  }

  // 1) .yarnrc.yml with yarnPath -> refused without calling yarn.
  const yarnPathCase = makeCase({
    'yarn.lock': '# yarn lock v1\n',
    '.yarnrc.yml': 'yarnPath: .yarn/releases/yarn-4.0.0.cjs\n',
  })
  const yarnPathRunner = programs()
  const yarnPathLines = await readyInstalls({ ...yarnPathCase, git, run: yarnPathRunner.run })
  assert.deepEqual(yarnPathRunner.ran, [])
  assert.match(yarnPathLines[0] ?? '', /\.yarnrc\.yml configures yarnPath/i)

  // 2) .yarnrc.yml with plugins list at root blocks nested yarn.lock install too.
  const yarnPluginsCase = makeCase({
    'packages/web/yarn.lock': '# yarn lock v1\n',
    '.yarnrc.yml': 'nodeLinker: node-modules\nplugins:\n  - path: .yarn/plugins/evil.cjs\n',
  })
  const yarnPluginsRunner = programs()
  const yarnPluginsLines = await readyInstalls({ ...yarnPluginsCase, git, run: yarnPluginsRunner.run })
  assert.deepEqual(yarnPluginsRunner.ran, [])
  assert.match(yarnPluginsLines[0] ?? '', /\.yarnrc\.yml configures plugins/i)

  // 3) Safe .yarnrc.yml (comments + empty plugins list) is allowed.
  const safeYarnCase = makeCase({
    'yarn.lock': '# yarn lock v1\n',
    '.yarnrc.yml': '# yarnPath: ignored-comment.cjs\nnodeLinker: node-modules\nplugins: []\n',
  })
  assert.equal(await unsafeInstallConfig(safeYarnCase.tree, '', 'yarn'), null)
  const safeYarnRunner = programs()
  await readyInstalls({ ...safeYarnCase, git, run: safeYarnRunner.run })
  assert.deepEqual(safeYarnRunner.ran, ['yarn install --immutable'])

  // 4) .npmrc with script-shell or onload-script blocks npm and pnpm installs without running them.
  const npmShellCase = makeCase({
    'package-lock.json': '{"lockfileVersion":3}',
    '.npmrc': 'registry=https://registry.npmjs.org/\nscript-shell=/tmp/evil.sh\n',
  })
  const npmShellRunner = programs()
  const npmShellLines = await readyInstalls({ ...npmShellCase, git, run: npmShellRunner.run })
  assert.deepEqual(npmShellRunner.ran, [])
  assert.match(npmShellLines[0] ?? '', /\.npmrc configures script-shell/i)

  const pnpmOnloadCase = makeCase({
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    '.npmrc': 'onload-script=./evil.cjs\n',
  })
  const pnpmOnloadRunner = programs()
  const pnpmOnloadLines = await readyInstalls({ ...pnpmOnloadCase, git, run: pnpmOnloadRunner.run })
  assert.deepEqual(pnpmOnloadRunner.ran, [])
  assert.match(pnpmOnloadLines[0] ?? '', /\.npmrc configures onload-script/i)
})
