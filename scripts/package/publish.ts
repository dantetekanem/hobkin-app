/**
 * What `release.ts` does only when it is asked to publish or to check a release: refuse a build that is not the one
 * named, look for a release already there, create it once with gh, and read it back as an installed app would.
 * Nothing here retries. A create that fails half way may have left a draft or a public release, which a person looks at.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { BUILD_CHIPS, releaseNames, releaseTag, REPOSITORY, shellLine, updateFeed, type Chip, type UpdateFeed } from './feed.ts'
import releaseConfig from './tauri.release.conf.json' with { type: 'json' }
import { updaterSignatureProblems } from './updater-signature.ts'

const repo = path.resolve(import.meta.dirname, '../..')
const { endpoints: [endpoint], pubkey } = releaseConfig.plugins.updater
const DOWNLOAD_MS = 600_000
const USAGE = `Usage: bun scripts/package/release.ts ["<notes>"]
       bun scripts/package/release.ts --publish --version <x.y.z> --commit <full sha> --notes "<notes>"
       bun scripts/package/release.ts --check --version <x.y.z> --commit <full sha>`

/** What `build.ts` left for one chip. The last three are paths. */
export interface Built {
  version: string
  commit: string
  dmg: string
  archive: string
  signature: string
}

type Builds = ReadonlyMap<Chip, Built>

interface Named {
  version: string
  commit: string
}

export type ReleaseRequest = { mode: 'gather'; notes: string } | ({ mode: 'publish'; notes: string } & Named) | ({ mode: 'check' } & Named)

/** Reads the command line. Only the word --publish uploads, and it takes no default for what it publishes. */
export function releaseRequest(args: readonly string[]): ReleaseRequest {
  const [first = '', ...rest] = args
  if (first !== '--publish' && first !== '--check') {
    // Notes may start with a Markdown dash, but not with an option given out of place.
    if (/^--\w/.test(first) || rest.length) throw Error(`--publish or --check comes first.\n${USAGE}`)
    return { mode: 'gather', notes: first }
  }
  const flags = first === '--publish' ? ['--version', '--commit', '--notes'] : ['--version', '--commit']
  const values = new Map<string, string>()
  for (let index = 0; index < rest.length; index += 2) {
    const [flag, value] = [rest[index]!, rest[index + 1]]
    if (!flags.includes(flag) || values.has(flag)) throw Error(`Unknown or repeated option: ${flag}\n${USAGE}`)
    if (!value?.trim() || /^--\w/.test(value)) throw Error(`${flag} needs a value.\n${USAGE}`)
    values.set(flag, value)
  }
  const required = (flag: string) => {
    const value = values.get(flag)
    if (value === undefined) throw Error(`${first} needs ${flag}.\n${USAGE}`)
    return value
  }
  const version = required('--version')
  const commit = required('--commit')
  releaseTag(version)
  return first === '--publish' ? { mode: 'publish', version, commit, notes: required('--notes') } : { mode: 'check', version, commit }
}

/** The command, to copy, that publishes or checks a version. */
export const publishCommand = ({ version, commit }: Named, notes: string) => shellLine(['bun', 'scripts/package/release.ts', '--publish', '--version', version, '--commit', commit, '--notes', notes])
const checkCommand = ({ version, commit }: Named) => shellLine(['bun', 'scripts/package/release.ts', '--check', '--version', version, '--commit', commit])

/** Refuses builds that are not whole, not the version and commit named, or not signed by the key installed apps hold. */
export function assertPublishable(builds: Builds, { version, commit }: Named): void {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw Error(`--commit takes the full commit ID, not ${commit}.`)
  for (const chip of BUILD_CHIPS) {
    const built = builds.get(chip)
    if (!built) throw Error(`There is no ${chip} build. Run build.ts for it first.`)
    if (built.version !== version || built.commit !== commit) {
      throw Error(`The ${chip} build is ${built.version} at ${built.commit}, not ${version} at ${commit}. Build that commit, or name the one that was built.`)
    }
    const problems = updaterSignatureProblems(readFileSync(built.archive), readFileSync(built.signature, 'utf8'), pubkey, version)
    if (problems.length) throw Error(`No installed app would take the ${chip} update archive: ${problems.join('; ')}.`)
  }
}

/** Runs gh against github.com, where the updater's endpoint is, whatever host the environment prefers. */
function gh(args: readonly string[]): string {
  const result = spawnSync('gh', args, {
    cwd: repo, encoding: 'utf8', timeout: DOWNLOAD_MS, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_DEBUG: '' },
  })
  if (result.error) throw Error(`gh could not run: ${result.error.message}`)
  if (result.status !== 0) {
    const reason = result.stderr.match(/HTTP \d{3}/)?.[0] ?? result.signal ?? `exit ${result.status}`
    throw Error(`gh ${args.slice(0, 2).join(' ')} failed (${reason}).`)
  }
  return result.stdout.trim()
}

/** With a tag already there, gh would ignore the commit named, and a draft would be a second one. */
function assertUnpublished({ version, commit }: Named): void {
  const tag = releaseTag(version)
  if (gh(['api', `repos/${REPOSITORY}/commits/${commit}`, '--jq', '.sha']) !== commit) {
    throw Error('GitHub did not confirm the build commit.')
  }
  const refs = gh(['api', `repos/${REPOSITORY}/git/matching-refs/tags/${tag}`, '--jq', '.[].ref']).split('\n')
  const releases = gh(['release', 'list', '--repo', REPOSITORY, '--limit', '1000',
    '--json', 'tagName,isDraft,isPrerelease', '--jq', '.[] | if .isDraft or .isPrerelease then "reserved:" + .tagName else .tagName end',
  ]).split('\n')
  if (refs.includes(`refs/tags/${tag}`) || releases.includes(tag) || releases.includes(`reserved:${tag}`)) {
    throw Error(`A tag, release or draft named ${tag} already exists. See https://github.com/${REPOSITORY}/releases. If it is public, check it with:\n  ${checkCommand({ version, commit })}`)
  }
  const newer = releases.find((name) => /^v\d+\.\d+\.\d+$/.test(name) && name.localeCompare(tag, 'en', { numeric: true }) > 0)
  if (newer) throw Error(`${newer} is newer than ${tag}. Refusing to move the update feed backwards.`)
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) })
  if (!response.ok) throw Error(`${url} answered HTTP ${response.status}.`)
  return Buffer.from(await response.arrayBuffer())
}

function parsedFeed(text: string): Partial<UpdateFeed> {
  try {
    return (JSON.parse(text) ?? {}) as Partial<UpdateFeed>
  } catch {
    throw Error('The public feed is not JSON.')
  }
}

/** Reads the release as an installed app and a new user would, signed in to nothing, and compares it with the builds. */
export async function checkPublic(builds: Builds, { version }: Named): Promise<void> {
  const feed = parsedFeed((await download(endpoint!)).toString('utf8'))
  if (feed.version !== version) throw Error(`The public feed offers version ${feed.version}, not ${version}.`)
  if (typeof feed.notes !== 'string' || typeof feed.pub_date !== 'string' ||
      !Number.isFinite(Date.parse(feed.pub_date)) || new Date(feed.pub_date).toISOString() !== feed.pub_date) {
    throw Error('The public feed has invalid release notes or a missing or invalid date.')
  }
  const signatures = Object.fromEntries([...builds].map(([chip, built]) => [chip, readFileSync(built.signature, 'utf8')]))
  const expected = updateFeed({ repository: REPOSITORY, version, notes: '', publishedAt: '', signatures })
  if (!isDeepStrictEqual(feed.platforms, expected.platforms)) throw Error(`The public feed does not hold the links and signatures of the ${version} build.`)

  for (const [chip, built] of builds) {
    const { url, signature } = expected.platforms[`darwin-${chip}`]!
    const archive = await download(url)
    const problems = updaterSignatureProblems(archive, signature, pubkey, version)
    if (problems.length) throw Error(`No installed app would take the public ${chip} update archive: ${problems.join('; ')}.`)
    if (!archive.equals(readFileSync(built.archive))) throw Error(`The public ${chip} update archive is not the one that was built.`)
    const dmg = await download(new URL(releaseNames(version, chip).dmg, url).href)
    if (!dmg.equals(readFileSync(built.dmg))) throw Error(`The public ${chip} DMG is not the one that was built.`)
  }
}

/** Creates the release with one gh command, then checks what the public gets. */
export async function publish(builds: Builds, named: Named, [, ...create]: readonly string[]): Promise<void> {
  try {
    assertUnpublished(named)
  } catch (error) {
    throw Error(`Nothing was uploaded. ${(error as Error).message}`)
  }
  const page = `https://github.com/${REPOSITORY}/releases`
  console.log(`\nUploading ${releaseTag(named.version)} to ${page}.`)
  try {
    gh(create)
  } catch (error) {
    throw Error(`${(error as Error).message}\nThis was not retried. ${releaseTag(named.version)} may be missing, a draft, or public: look at ${page} before anything else. If it is public, check it with:\n  ${checkCommand(named)}`)
  }
  try {
    await checkPublic(builds, named)
  } catch (error) {
    throw Error(`${releaseTag(named.version)} was created, but the public check failed: ${(error as Error).message}\nDo not publish it again. Look at ${page}, then repeat only the check:\n  ${checkCommand(named)}`)
  }
}
