import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Level, Unit } from '#shared/review/assessment.ts'
import { captureChange, type ChangeReader } from '#shared/review/capture.ts'
import { prepareReview } from '#shared/review/prepare.ts'
import { SIZE_LIMIT, type Review } from '#shared/review/types.ts'
import { LARGE } from '../../packages/change-review/src/scouts.ts'
import { MAX_DETAILED, unitStory, type UnitPlace } from '../src/review/unit-story.ts'

const BASE = 'b'.repeat(40)
const HEAD = 'c'.repeat(40)
const STORY = '# Bill by the day\n\n## Opening\n\n**Does:** Bills each customer by the day.\n'

/** A change in memory: Ruby services that each change one method, and the other files given, added. */
async function reviewOf(services: number, others: readonly string[]): Promise<Review> {
  const base: Record<string, string> = {}
  const head: Record<string, string> = {}
  for (let index = 1; index <= services; index += 1) {
    base[`app/services/step${index}.rb`] = `class Step${index}\n  def run = ${index}\nend\n`
    head[`app/services/step${index}.rb`] = `class Step${index}\n  def run = ${index} + 1\nend\n`
  }
  for (const path of others) head[path] = path.endsWith('.ts') ? `export type T = { id: string }\n` : `${path}\n`
  const reader: ChangeReader = {
    changed: async () => Object.keys(head).map((path) => ({ path, status: path in base ? ('modified' as const) : ('added' as const) })),
    read: async (commit, path) => {
      const text = (commit === BASE ? base : head)[path]
      return text == null ? { kind: 'missing' } : { kind: 'text', text }
    },
  }
  const capture = await captureChange(reader, BASE, HEAD)
  return prepareReview({ id: 'pr:acme/billing/7', change: { project: 'acme/billing', item: '#7', title: 'Bill by the day', branch: 'daily' }, capture, spec: null, readHead: async () => null })
}

/** One unit per service, at the levels given, in the order the story walks them. */
function unitsOf(levels: readonly Level[]): { units: Unit[]; places: UnitPlace[] } {
  const units = levels.map((level, index): Unit => ({
    id: `u${index + 1}`,
    title: `Step ${index + 1} bills by the day`,
    level,
    critical: false,
    nodes: [`n${index + 1}`],
    grouping: 'single',
    story_order: index + 1,
    where: 'Stop 1.',
    what: `Step ${index + 1} now adds one.`,
    code: [],
    facts: { effect: { value: 'behaviour', evidence: '' }, proof: { value: 'none', evidence: '' }, exposure: { value: 'everyone', evidence: '' }, undo: { value: 'rollback', evidence: '' } },
    why_level: [],
    would_change: [],
    watch: 'not assessed',
    questions: [],
    reading_minutes: 1,
  }))
  const places = levels.map((_, index): UnitPlace => ({ id: `n${index + 1}`, kind: 'function', path: `app/services/step${index + 1}.rb`, lines: [2, 2], change: 'modified' }))
  return { units, places }
}

const generated = Array.from({ length: 60 }, (_, index) => `app/graphql/generated/type_${String(index + 1).padStart(2, '0')}.ts`)
const docs = Array.from({ length: 10 }, (_, index) => `docs/billing/page_${index + 1}.md`)
const lockfiles = ['pnpm-lock.yaml', 'Gemfile.lock']

test('the change review and the graph agree on what is large', () => {
  assert.deepEqual(LARGE, SIZE_LIMIT)
})

test('a large change walks at most 12 parts in detail, those that need the reader first, and folds the rest into one general step', async () => {
  // Fifteen services: three need the reader, eleven are worth a look and one is safe, beside 72 files that run nothing.
  const review = await reviewOf(15, [...generated, ...docs, ...lockfiles])
  const { units, places } = unitsOf([...Array<Level>(3).fill('high'), ...Array<Level>(11).fill('mid'), 'safe'])
  const story = unitStory(review, { units, places, words: null, story: STORY, buckets: [] })

  const walks = story.filter((step) => step.kind === 'walk')
  const detailed = walks.filter((step) => step.unit)
  assert.equal(detailed.length, MAX_DETAILED)
  assert.deepEqual(detailed.map((step) => step.unit), ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9', 'u10', 'u11', 'u12'])
  assert.deepEqual(detailed.slice(2, 4).map((step) => step.level), ['high', 'mid'])
  // No caller steps: every detailed step is a part, and one general step comes after them, the closing's place kept.
  assert.equal(walks.length, MAX_DETAILED + 1)
  const rest = walks.at(-1)!
  assert.equal(story.indexOf(rest), MAX_DETAILED + 1)
  assert.deepEqual([rest.id, rest.title, rest.level, rest.unit], ['rest', 'The rest of the change', 'mid', undefined])
  assert.equal(rest.text, 'The other 75 files: generated files, docs, code and lockfiles. 2 more parts worth a look: Step 13 bills by the day and Step 14 bills by the day.')
  // It frames a few of the files it folds, one of each of its largest kinds, and no test.
  const paths = rest.focus.map((id) => review.nodes.find((node) => node.id === id)!.subtitle)
  assert.ok(rest.focus.length >= 1 && rest.focus.length <= 3)
  assert.ok(paths[0]?.startsWith('app/graphql/generated/'), String(paths))
  assert.ok(paths.every((path) => !places.slice(0, MAX_DETAILED).some((place) => place.path === path)), 'nothing walked in detail is framed again')
})

test('a large change whose other files run nothing says so in its general step', async () => {
  const review = await reviewOf(3, [...generated, ...lockfiles])
  const { units, places } = unitsOf(['high', 'high', 'mid'])
  const story = unitStory(review, { units, places, words: null, story: STORY, buckets: [] })
  const rest = story.find((step) => step.id === 'rest')!
  assert.deepEqual([rest.text, rest.level], ['The other 62 files: generated files and lockfiles. Safe: nothing that runs changed.', 'safe'])
  assert.deepEqual(story.filter((step) => step.unit).map((step) => step.unit), ['u1', 'u2', 'u3'])
})

test('a small change keeps its story: every unit a step, in the order the story walks, and no general step', async () => {
  const review = await reviewOf(14, docs.slice(0, 2))
  const { units, places } = unitsOf([...Array<Level>(7).fill('mid'), 'high', ...Array<Level>(6).fill('safe')])
  const story = unitStory(review, { units, places, words: null, story: STORY, buckets: [] })
  assert.deepEqual(story.filter((step) => step.kind === 'walk').map((step) => step.unit), units.map((unit) => unit.id))
  assert.equal(story.some((step) => step.id === 'rest'), false)
})
