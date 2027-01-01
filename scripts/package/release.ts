import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BUILD_CHIPS, FEED, releaseCommand, releaseNames, REPOSITORY, updateFeed, type Chip } from './feed.ts'
import { assertPublishable, checkPublic, publish, publishCommand, releaseRequest, type Built } from './publish.ts'

/**
 * Gathers what `build.ts` made for each chip into `dist/release/`, under the names the files are published with,
 * and writes the updater's feed beside them. Run it after the builds:
 *
 *   bun scripts/package/release.ts "What changed in this version."
 *
 * `build.ts` copies a chip's DMG, updater archive and signature to `dist/built/<chip>/` only once they are signed,
 * notarized, stapled and checked, so nothing else can reach a release. A chip that was not built is left out, and
 * says so. It uploads nothing, and prints the command that publishes:
 *
 *   bun scripts/package/release.ts --publish --version <x.y.z> --commit <full sha> --notes "What changed."
 *
 * That gathers the same way, but only builds of that version and commit whose archive the release config's key signed,
 * creates release `v<version>` of the repository the config's updater endpoint names, once, and then checks the public
 * files against the builds. To repeat only that check, which changes nothing here or there:
 *
 *   bun scripts/package/release.ts --check --version <x.y.z> --commit <full sha>
 */

const repo = path.resolve(import.meta.dirname, '../..')
const built = path.join(repo, 'dist/built')
const out = path.join(repo, 'dist/release')

/** What `build.ts` left for one chip, or null when that chip was not built. */
function builtFor(chip: Chip): Built | null {
  const folder = path.join(built, chip)
  const record = path.join(folder, 'build.json')
  if (!existsSync(record)) return null
  const { version, commit, dmg, notarized, chip: target } = JSON.parse(readFileSync(record, 'utf8')) as { version: string; commit: string; dmg: string; notarized?: boolean; chip?: unknown }
  if (target !== chip) throw Error(`The recorded target does not match the ${chip} build folder. Rebuild it before gathering.`)
  if (notarized !== true) throw Error(`The ${chip} build of ${version} was not notarized, so it cannot go out.`)

  if (typeof dmg !== 'string' || path.basename(dmg) !== dmg || !dmg.endsWith('.dmg')) {
    throw Error(`Invalid DMG name in the ${chip} build record.`)
  }

  const files = {
    version,
    commit,
    dmg: path.join(folder, dmg),
    archive: path.join(folder, 'hobkin.app.tar.gz'),
    signature: path.join(folder, 'hobkin.app.tar.gz.sig'),
  }
  for (const file of [files.dmg, files.archive, files.signature]) {
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (!info?.isFile() || !info.size) throw Error(`The ${chip} build of ${version} needs a nonempty file at ${file}.`)
  }
  return files
}

function findBuilds(): Map<Chip, Built> {
  const builds = new Map<Chip, Built>()
  for (const chip of BUILD_CHIPS) {
    const found = builtFor(chip)
    if (found) builds.set(chip, found)
    else console.log(`No ${chip} build was found, so it is left out.`)
  }
  return builds
}

/** Fills `dist/release/`, and returns the version, its commit and the gh command that publishes the folder. */
function gather(builds: ReadonlyMap<Chip, Built>, notes: string) {
  const versions = new Set([...builds.values()].map((found) => `${found.version} at ${found.commit}`))
  if (versions.size > 1) throw Error(`The builds are of different versions or commits (${[...versions].join(', ')}). Build every chip from the same commit.`)
  const [first] = builds.values()
  if (!first) throw Error('No build was found. Run build.ts for each chip first.')
  const { version, commit } = first
  const published: string[] = []
  const signatures: Partial<Record<Chip, string>> = {}
  for (const [chip, found] of builds) signatures[chip] = readFileSync(found.signature, 'utf8')
  const feed = updateFeed({ repository: REPOSITORY, version, notes, publishedAt: new Date().toISOString(), signatures })

  // Only now is the old folder replaced, so a run that fails above leaves the last release's files where they were.
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })

  for (const [chip, found] of builds) {
    const names = releaseNames(version, chip)
    copyFileSync(found.dmg, path.join(out, names.dmg))
    copyFileSync(found.archive, path.join(out, names.archive))
    published.push(names.dmg, names.archive)
  }

  writeFileSync(path.join(out, FEED), `${JSON.stringify(feed, null, 2)}\n`)
  const notesFile = path.join(out, 'notes.md')
  writeFileSync(notesFile, `${notes}\n`)

  for (const name of [...published, FEED]) {
    const file = path.join(out, name)
    const megabytes = (statSync(file).size / 1024 / 1024).toFixed(1)
    const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
    console.log(`${name}  ${megabytes} MB  sha256 ${sha256}`)
  }
  const fromRepo = (file: string) => path.relative(repo, file)
  const command = releaseCommand({
    repository: REPOSITORY,
    version,
    commit,
    notesFile: fromRepo(notesFile),
    files: [...published, FEED].map((name) => fromRepo(path.join(out, name))),
  })
  return { version, commit, command }
}

async function main(): Promise<void> {
  const request = releaseRequest(process.argv.slice(2))
  const builds = findBuilds()
  if (request.mode === 'gather') {
    const made = gather(builds, request.notes)
    console.log(`\nVersion ${made.version}, in ${path.relative(repo, out)}. Nothing was uploaded. To publish it, run this from the repository folder:\n\n${publishCommand(made, request.notes || '<what changed>')}`)
    return
  }
  assertPublishable(builds, request)
  if (request.mode === 'publish') await publish(builds, request, gather(builds, request.notes).command)
  else await checkPublic(builds, request)
  console.log(`\nVersion ${request.version} is public: the feed, the update archive with its signature, and the DMG are the ones that were built.`)
}

main().catch((error: unknown) => {
  console.error(`\nrelease: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
