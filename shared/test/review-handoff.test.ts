import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHandoff, readHandoff } from '../review/handoff.ts'
import type { Note } from '../review/notes.ts'
import type { Review } from '../review/types.ts'

const review = { change: { title: 'Change', head: 'abc', description: 'private description' }, snapshot: 'snapshot', summary: 'Review summary', files: [{ contents: 'private source' }] } as unknown as Review
const note: Note = { id: 'n', step: 's', target: { kind: 'lines', fileId: 'f', side: 'added', startLine: 2, endLine: 3, hash: 'hash' }, intent: 'question', text: 'Question', author: 'user', at: 1, sent: 2 }

test('selected notes retain anchors across independent JSON import without private fields', () => {
  const handoff = createHandoff(review, [note, { ...note, id: 'other', text: 'private note' }], new Set(['n']), 'Next step')
  const json = JSON.stringify(handoff)
  assert.doesNotMatch(json, /private|sent/)
  const imported = readHandoff(json)
  assert.deepEqual(imported, handoff)
  assert.deepEqual(imported.notes[0]?.target, note.target)
  assert.equal(imported.notes[0]?.step, 's')
})

test('a second empty home reads the bundle without local review state or writes', () => {
  const home = mkdtempSync(join(tmpdir(), 'review-handoff-'))
  try {
    const path = join(home, 'handoff.json')
    writeFileSync(path, JSON.stringify(createHandoff(review, [note], new Set(['n']), 'Next step')))
    const module = new URL('../review/handoff.ts', import.meta.url).href
    const result = spawnSync(process.execPath, ['-e', `import { readHandoff } from ${JSON.stringify(module)}; console.log(JSON.stringify(readHandoff(await Bun.file(process.argv[1]).text())))`, path], {
      env: { ...process.env, HOME: home, HOBKIN_HOME: home }, encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout).notes[0].target, note.target)
    assert.deepEqual(readdirSync(home), ['handoff.json'])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('rejects invalid version, unexpected fields, malformed anchors and oversized files', () => {
  const handoff = createHandoff(review, [note], new Set(['n']), '')
  for (const candidate of [{ ...handoff, version: 2 }, { ...handoff, home: '/private' }, { ...handoff, notes: [{ ...handoff.notes[0], target: { ...note.target, startLine: -1 } }] }]) {
    assert.throws(() => readHandoff(JSON.stringify(candidate)))
  }
  assert.throws(() => readHandoff('x'.repeat(256 * 1024 + 1)))
  assert.throws(() => readHandoff('{'))
})
