// Prepare files for review, never inside the directory the host and window discover.
import { execFileSync } from 'node:child_process'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { omittedFromReview as skipped, reviewedDigest } from '../host/src/reviewed-source.ts'
const githubTree = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/tree\/([a-f0-9]{40})(?:\/([\w./-]+))?\/?$/

function copyFolder(source: string, destination: string) {
  cpSync(source, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter(file) {
      if (skipped(basename(file))) return false
      const stat = lstatSync(file)
      if (!stat.isDirectory() && !stat.isFile()) throw Error(`Cannot review ${file}: links and special files are not supported.`)
      return true
    },
  })
}

function copyGitTree(scratch: string, repository: string, commit: string, subfolder: string, destination: string) {
  const objects = join(scratch, '.objects')
  const git = (...args: string[]) => execFileSync('git', ['--git-dir', objects, ...args], { timeout: 120_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  try {
    git('init', '--bare', '--quiet', '--template=')
    git('fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', repository, commit)
    const tree = subfolder ? `${commit}:${subfolder}` : commit
    mkdirSync(destination)
    // Read blobs, not a checkout: no repository hooks, filters, submodules or linked files run.
    for (const entry of git('ls-tree', '-rz', tree).toString().split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t')
      const path = entry.slice(tab + 1)
      const names = path.split('/')
      if (names.some(skipped)) continue
      if (names.some((name) => /[\\:\x00-\x1f]/.test(name))) throw Error('Unsupported Git filename.')
      const [mode, , hash] = entry.slice(0, tab).split(' ')
      if (!hash || (mode !== '100644' && mode !== '100755')) throw Error(`Cannot review ${path}: links and submodules are not supported.`)
      const target = join(destination, ...names)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, git('cat-file', 'blob', hash), { flag: 'wx', mode: mode === '100755' ? 0o755 : 0o644 })
    }
  } finally { rmSync(objects, { recursive: true, force: true }) }
}

function prepare(source?: string) {
  if (!source) throw Error('Give one local integration folder or a GitHub tree URL pinned to a full commit.')
  const remote = source.includes('://')
  const match = source.match(githubTree)
  if (remote && !match) throw Error('Use https://github.com/OWNER/REPO/tree/FULL_COMMIT[/folder], pinned to the 40-character commit.')
  const subfolder = (match?.[4] ?? '').replace(/\/$/, '')
  if (match && [match[1]!, match[2]!, ...subfolder.split('/').filter(Boolean)].some((name) => name === '.' || name === '..')) throw Error('Invalid GitHub path.')
  const id = basename(match ? subfolder || match[2]! : resolve(source))
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw Error('Choose a folder named after its integration id (lowercase letters, digits and hyphens).')
  const scratch = mkdtempSync(join(tmpdir(), 'hobkin-integration-'))
  const destination = join(scratch, id)
  try {
    if (match) copyGitTree(scratch, `https://github.com/${match[1]}/${match[2]}.git`, match[3]!, subfolder, destination)
    else copyFolder(resolve(source), destination)
    if (!lstatSync(join(destination, 'integration.ts'), { throwIfNoEntry: false })?.isFile()) throw Error('This folder has no integration.ts file.')
    return destination
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true })
    throw error
  }
}

try {
  const args = process.argv.slice(2)
  const review = args[0] === '--review'
  if (review) args.shift()
  const source = args.length === 1 ? args[0] : undefined
  if (!source) throw Error('Give one local integration folder or pinned GitHub tree URL, optionally after --review.')
  const folder = prepare(source)
  if (!review) console.log(folder)
  else {
    try {
      console.log(JSON.stringify({ review: folder, registration: { folder: source.startsWith('https://') ? folder : resolve(source), sha256: reviewedDigest(folder) } }))
    } catch (error) { rmSync(dirname(folder), { recursive: true, force: true }); throw error }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
