import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProofRunSummary } from '#shared/protocol/proofs.ts'
import type { ReviewListItem } from '#shared/review/status.ts'
import { groupOf, sampleWork } from '../src/features/work/sample.ts'
import { artifactRows, filterArtifacts, projectRoot, type ArtifactSources } from '../src/features/projects/artifacts.ts'
import { editionChanges, emptyShelf, fileKind, readArtifacts, saveArtifacts, shelfKey, validLocation, webAddress } from '../src/features/projects/artifact-shelf.ts'

const work = sampleWork()
const project = { ...work.projects[0]!, slug: 'film', repo: 'org/film', models: [], state: 'chosen' as const }
const head = 'a'.repeat(40)
const at = '2026-12-30T12:00:00Z'
const change = { ...work.finished[0]!.changes[0]!, slug: 'film', head, item: 'cut', key: 'film:cut', title: 'Export', proof: 'Two smoke tests', about: 'Render frames', pr: null }
const review: ReviewListItem = { project: 'film', id: 'change:film:cut', kind: 'change', title: 'Review', head, state: 'ready', updatedAt: at, phase: null, error: null }
const inputs: ArtifactSources = { project, projects: [project], finished: [], reviews: [], reports: [], runs: [], decided: [], merged: [], guide: null }
const rows = (more: Partial<ArtifactSources>) => artifactRows({ ...inputs, ...more }, emptyShelf())

test('a change and its prepared diff form one output only at the exact project, item and commit', () => {
  const finished = [groupOf('needs', [change, { ...change, slug: 'elsewhere', title: 'Wrong' }])]
  const result = rows({ finished, reviews: [review] })
  assert.equal(result.length, 1)
  assert.deepEqual(result[0]?.target, { type: 'review', head, id: review.id })
  assert.equal(result[0]?.needsReview, true)
  assert.equal(filterArtifacts(result, 'Smoke frames aaa', 'Change', 'review').length, 1)
  assert.equal(filterArtifacts(result, 'Smoke', 'Report', 'all').length, 0)
  for (const reviews of [[review, review], [{ ...review, head: 'b'.repeat(40) }], [{ ...review, outdated: { builtFor: head } }], [{ ...review, comparison: 'integrated' as const }], [{ ...review, project: 'other' }]]) {
    const projected = rows({ finished, reviews })
    assert.equal(projected.length, 1)
    assert.equal(projected[0]?.target, undefined)
  }
  const pull = { ...review, kind: 'pull' as const, project: 'org/film', id: 'pr:org/film/4' }
  assert.equal(rows({ reviews: [pull] }).length, 1)
  const pr = 'https://github.com/org/film/pull/4'
  const pullChange = [groupOf('needs', [{ ...change, pr }])]
  const combined = rows({ reviews: [pull], finished: pullChange })
  assert.equal(combined.length, 1)
  assert.deepEqual(combined[0]?.target, { type: 'review', id: pull.id, head })
  assert.equal(combined[0]?.pull, pr)
  assert.equal(rows({ finished: [groupOf('merge', [{ ...change, pr: 'https://github.com/other/film/pull/4' }])] })[0]?.pull, undefined)
  assert.equal(rows({ finished: pullChange, reviews: [{ ...pull, head: 'f'.repeat(40) }] })[0]?.target, undefined)
  assert.equal(rows({ reviews: [pull], projects: [project, { ...project, slug: 'fork' }] }).length, 0)
  assert.equal(rows({ reviews: [{ ...pull, id: 'pr:another/film/4' }] }).length, 0)
})

test('only useful published Work documents, the matching guide and actual merges enter the catalog', () => {
  const report = { id: 'r', title: 'Delivery', scheduleId: 'work.film.do', at, outcome: 'completed', body: 'Useful: shipped\n\napi_key=redacted-test' }
  const guide = { slug: 'film', text: '# Run locally', commit: head, writtenAt: at, pending: null, lastRun: null, sources: ['README.md'], refused: null }
  const merge = { slug: 'film', item: 'cut', at, outcome: 'merged-by-you' as const, title: 'Merged', head: 'b123456', sentBack: 2 }
  const source = { reports: [report, { ...report, id: 'f', outcome: 'failed' }, { ...report, id: 'n', body: 'Nothing new.' }, { ...report, id: 'l', scheduleId: 'work.film.look' }, { ...report, id: 'o', scheduleId: 'work.films.do' }],
    guide, decided: [merge, { ...merge, item: 'no', outcome: 'declined' as const }, { ...merge, slug: 'other', item: 'x' }],
    merged: [{ ...merge, kind: 'fix', deploy: 'Not deployed', held: null, rate: 8 }] }
  const result = rows(source)
  assert.deepEqual(result.map(r => r.kind).sort(), ['Change', 'Document', 'Report'])
  assert.equal(filterArtifacts(result, 'Not deployed', '', 'all').length, 1)
  assert.equal(filterArtifacts(result, 'redacted-test', '', 'all').length, 0)
  assert.equal(rows({ guide: { ...guide, slug: 'other' } }).length, 0)
  assert.notEqual(rows({ guide })[0]?.version, rows({ guide: { ...guide, writtenAt: '2026-12-31T12:00:00Z' } })[0]?.version)
  assert.equal(rows({ ...source, project: { ...project, kind: 'goal' } }).length, 1)
  assert.equal(rows({ ...source, project: { ...project, state: 'dropped' } }).length, 0)
})

test('repeat merges of one item keep distinct commits, and deployment evidence stays at its own version', () => {
  const record = { slug: 'film', item: 'cut', at, outcome: 'merged-by-itself' as const, title: 'Film', head: 'b123456', sentBack: 1 }
  const newer = { ...record, head: 'c123456', at: '2026-12-31T12:00:00Z' }
  const result = rows({ decided: [newer, record, record, { ...record, slug: 'inactive', head: 'c123452' }],
    merged: [{ ...record, kind: 'fix', deploy: 'Staging verified', held: true, rate: 8 }] })
  assert.deepEqual(result.map(row => row.version), [newer.head, record.head])
  assert.equal(new Set(result.map(row => row.id)).size, 2)
  assert.deepEqual(filterArtifacts(result, 'Staging', '', 'all').map(row => row.version), [record.head])
})

test('spec and recent run evidence deduplicate by run, never by filename or similarity', () => {
  const spec = '_specs/tla/Export.tla'
  const run: ProofRunSummary = { id: 'p', project: 'film', spec, tool: 'TLC', head, workers: 1, started: at, finished: at, outcome: 'holds', counts: false, steps: [], stats: { generated: 30, distinct: 17, queue: 0, depth: 2 }, rules: [], actions: [] }
  const result = rows({ project: { ...project, models: [{ spec, run: 'p', state: 'unproven' }] }, runs: [run, { ...run, id: 'active', outcome: 'checking' }, { ...run, id: 'other', project: 'films' }] })
  assert.equal(result.length, 1)
  assert.deepEqual(result[0]?.target, { type: 'proof', id: 'p' })
  assert.equal(filterArtifacts(result, '17', '', 'all').length, 1)
  assert.equal(result[0]?.needsReview, true)
  assert.equal(rows({ project: { ...project, models: [{ spec, run: 'p', state: 'holds' }] }, runs: [{ ...run, project: 'films' }] })[0]?.target, undefined)
})

test('explicit references are safe to display, never inferred from folders, URLs or hidden paths', () => {
  const path = '/Projects/Film'
  const known = { slug: 'film', state: 'chosen', path }
  assert.equal(projectRoot({ projects: [known] }, project.slug), path)
  for (const entry of [{ projects: [known, known] }, { projects: [{ ...known, state: 'skipped' }] }, { projects: [{ ...known, path: '/x/../y' }] }, null]) assert.equal(projectRoot(entry, project.slug), null)
  for (const location of ['../film', '/other/doc', '.env', 'a/.git/config', 'id_rsa', 'keys.pem', 'credentials.json', 'data\\other', 'javascript:alert(1)', 'data:text/plain,abc', 'http://site.test', 'https://user:password@site.test/', 'https://site.test/file?token=a', 'https://site.test/#secret', 'https://site.test/%0a']) assert.equal(validLocation(location), false, location)
  assert.equal(webAddress('https://site.test/page'), 'https://site.test/page')
  for (const location of ['docs/draft.md', 'assets/shot.mov', 'v2.zip', 'meshes/foo.glb', 'clips/theme.wav', 'data/file.csv', 'sketch.mmd']) assert.equal(validLocation(location), true)
  assert.deepEqual(['draft.md', 'shot.mov', 'v2.zip', 'foo.glb', 'theme.wav', 'file.csv', 'sketch.mmd'].map(fileKind), ['Document', 'Video', 'Build', '3D', 'Audio', 'Dataset', 'Diagram'])
})

test('local documents compare revisions, reset their review, and keep table links without reading a file', () => {
  const draft = { title: 'Cut list', at, reviewed: true, location: 'docs/cut.md', label: 'first', body: '# Scenes\nFire\nPorch' }
  const current = { ...draft, location: 'docs/cut2.md', label: 'release', reviewed: false, body: '# Scenes\nLanding\nPorch' }
  const item = { id: 'cut', editions: [draft, current] }
  const table = { id: 'durations', name: 'Durations', fields: [{ name: 'Seconds', id: 's', kind: 'number' as const }], rows: [{ id: 'row', item: 'local:cut', cells: { s: '4' } }] }
  const shelf = { ...emptyShelf(), items: [item], tables: [table] }
  const stored = readArtifacts({ getItem: () => JSON.stringify(shelf), setItem: () => assert.fail() }, 'film')
  assert.deepEqual(stored.shelf, shelf)
  const output = artifactRows(inputs, stored.shelf)
  assert.equal(filterArtifacts(output, 'Landing release', '', 'review')[0]?.id, table.rows[0]?.item)
  assert.equal(filterArtifacts(output, 'seconds', '', 'local')[0]?.table, table.id)
  assert.equal(editionChanges([draft]), null)
  const diff = editionChanges(item.editions)
  assert.ok(diff)
  assert.ok(diff.includes('- Fire') && diff.includes('+ Landing') && diff.includes('- docs/cut.md') && diff.includes('+ docs/cut2.md'))
  assert.doesNotMatch(diff, /Porch/)
})

test('local version notes stay at their source, stale writes and corrupt storage are refused', () => {
  const key = shelfKey('one', project, '/Film')
  assert.notEqual(key, shelfKey('two', project, '/Film'))
  assert.notEqual(key, shelfKey('one', { ...project, slug: 'another' }, '/Film'))
  assert.notEqual(key, shelfKey('one', project, '/Another'))
  assert.equal(key, shelfKey('one', { ...project, paused: true }, '/Film'))
  const data = new Map<string, string>()
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, text: string) => data.set(key, text) }
  const first = readArtifacts(storage, key)
  const live = { ...inputs, finished: [groupOf('merge', [change])] }
  const { id, version } = artifactRows(live, first.shelf)[0]!
  const next = { ...first.shelf, notes: [{ id, version, text: 'Check reel', at }] }
  assert.equal(saveArtifacts(storage, key, first, next).problem, '')
  assert.equal(data.get(key)?.includes('Render frames'), false)
  const saved = readArtifacts(storage, key)
  assert.deepEqual(saved.shelf, next)
  assert.equal(artifactRows(live, saved.shelf)[0]?.note, 'Check reel')
  const moved = artifactRows({ ...live, finished: [groupOf('merge', [{ ...change, head: 'b'.repeat(40) }])] }, saved.shelf)
  assert.equal(moved.find(row => row.kind === 'Change')?.note, undefined)
  assert.ok(filterArtifacts(moved, 'reel', '', 'local').length)
  assert.ok(saveArtifacts(storage, key, first, emptyShelf()).problem)
  assert.equal(data.get(key), saved.raw!)
  data.set(key, '{bad')
  assert.ok(saveArtifacts(storage, key, readArtifacts(storage, key), next).problem)
  assert.equal(data.get(key), '{bad')
})
