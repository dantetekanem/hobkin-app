import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as hegel from '@hegeldev/hegel'
import * as gs from '@hegeldev/hegel/generators'
import { changedCode } from '../src/changed-code.ts'
import type { FileDiff, ReviewNode } from '../src/types.ts'

type Part = Pick<ReviewNode, 'id' | 'path' | 'lines' | 'change'>

const PATH = 'src/cart.ts'
const read = new Set([PATH])
const part = (id: string, lines: [number, number], change: Part['change'] = 'modified'): Part => ({ id, path: PATH, lines, change })
/** A file with one hunk: its first line on each side, then its lines. */
const file = (oldStart: number, newStart: number, lines: string[]): FileDiff => ({
  path: PATH,
  hunks: [{ oldStart, oldLines: lines.filter((line) => line[0] !== '+').length, newStart, newLines: lines.filter((line) => line[0] !== '-').length, lines }],
})
const added = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `+line ${from + index}`)
const isChange = (line: string) => line[0] === '+' || line[0] === '-'

describe('changedCode', () => {
  it('gives each part of a new file its own lines, all of them, and keeps the lines between parts beside the file', () => {
    const { parts, rest } = changedCode([file(0, 1, added(1, 130))], [part('n1', [5, 60], 'added'), part('n2', [70, 130], 'added')], read)

    assert.equal(parts.n1, ['@@ -0,0 +2,62 @@', ...added(2, 63)].join('\n'), 'every line of the part, with three around it')
    assert.equal(parts.n2, ['@@ -0,0 +67,64 @@', ...added(67, 130)].join('\n'))
    assert.deepEqual(rest, [{ path: PATH, code: ['@@ -0,0 +1,7 @@', ...added(1, 7), '@@ -0,0 +58,15 @@', ...added(58, 72)].join('\n') }])
  })

  it('shows a removed part the lines it had at base, and leaves them out of the part they were next to', () => {
    const hunk = [' const a = 1', '-export function gone() {', '-  return 1', '-}', ' export function kept() {', '-  return 2', '+  return 3', ' }']
    const { parts, rest } = changedCode([file(40, 90, hunk)], [part('gone', [41, 43], 'removed'), part('kept', [91, 93])], read)

    assert.equal(parts.gone, ['@@ -40,6 +90,3 @@', ...hunk.slice(0, 7)].join('\n'))
    assert.equal(parts.kept, ['@@ -42,5 +91,3 @@', ...hunk.slice(2)].join('\n'))
    assert.deepEqual(rest, [])
  })

  it('leaves a line to the smallest part that holds it: the class shows only what no method does', () => {
    const { parts } = changedCode([file(0, 1, added(1, 40))], [part('class', [1, 40], 'added'), part('method', [10, 30], 'added'), part('same', [10, 30], 'added')], read)

    assert.equal(parts.method, ['@@ -0,0 +7,27 @@', ...added(7, 33)].join('\n'))
    assert.equal(parts.class, ['@@ -0,0 +1,12 @@', ...added(1, 12), '@@ -0,0 +28,13 @@', ...added(28, 40)].join('\n'))
    assert.equal(parts.same, undefined, 'a line is shown once')
  })

  it('says nothing of blank lines outside the parts, or of what git says of the end of a file', () => {
    const { parts, rest } = changedCode([file(1, 1, ['-old', '+new', '\\ No newline at end of file']), { path: 'src/blank.ts', hunks: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 2, lines: [' a', '+'] }] }], [part('n1', [1, 1])], new Set([PATH, 'src/blank.ts']))

    assert.deepEqual([parts, rest], [{ n1: '@@ -1,1 +1,1 @@\n-old\n+new' }, []])
  })

  it('reads a file outside the read ones only where a part holds its lines', () => {
    const { parts, rest } = changedCode([file(0, 1, added(1, 20)), { path: 'bun.lock', hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+lock'] }] }], [part('n1', [10, 10], 'added')], new Set())

    assert.deepEqual([parts, rest], [{ n1: ['@@ -0,0 +7,7 @@', ...added(7, 13)].join('\n') }, []])
  })

  it('loses no changed line and numbers every line right, whatever the change and however the parts lie', () => {
    hegel.test((tc) => {
      const range = (count: number, name: string): [number, number] => {
        const ends = [tc.draw(gs.integers({ minValue: 1, maxValue: count }), `${name} from`), tc.draw(gs.integers({ minValue: 1, maxValue: count }), `${name} to`)]
        return [Math.min(...ends), Math.max(...ends)]
      }
      const marks = Array.from({ length: tc.draw(gs.integers({ minValue: 1, maxValue: 60 }), 'lines') }, (_, index) => tc.draw(gs.sampledFrom([' ', '+', '-', '+']), `mark ${index}`))
      const [oldStart, newStart] = [tc.draw(gs.integers({ minValue: 1, maxValue: 50 }), 'oldStart'), tc.draw(gs.integers({ minValue: 1, maxValue: 50 }), 'newStart')]
      const lines = marks.map((mark, index) => `${mark}text ${index}`)
      const parts = Array.from({ length: tc.draw(gs.integers({ minValue: 0, maxValue: 6 }), 'parts') }, (_, index) =>
        part(`n${index}`, range(110, `part ${index}`), tc.draw(gs.sampledFrom(['modified', 'added', 'removed'] as const), `change ${index}`)))

      const diff = file(oldStart, newStart, lines)
      const found = changedCode([diff], parts, read)
      const texts = [...Object.values(found.parts), ...found.rest.map(({ code }) => code)]
      const shown = new Set(texts.flatMap((text) => text.split('\n')))
      for (const line of lines.filter(isChange)) assert.ok(shown.has(line), `${line} is shown`)

      const at = new Map<string, { old: number; next: number }>()
      // As git writes it: a side with no lines is numbered by the line before it, in a hunk and in a piece of one.
      let [old, next] = [oldStart + (diff.hunks[0]!.oldLines ? 0 : 1), newStart + (diff.hunks[0]!.newLines ? 0 : 1)]
      for (const line of lines) {
        at.set(line, { old, next })
        if (line[0] !== '+') old += 1
        if (line[0] !== '-') next += 1
      }
      for (const text of texts) {
        let [before, after] = [0, 0]
        for (const line of text.split('\n')) {
          const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(line)
          if (header) {
            const [from, oldLines, to, newLines] = header.slice(1).map(Number) as [number, number, number, number]
            ;[before, after] = [oldLines ? from : from + 1, newLines ? to : to + 1]
            continue
          }
          assert.deepEqual({ old: before, next: after }, at.get(line), `the place of ${line}`)
          if (line[0] !== '+') before += 1
          if (line[0] !== '-') after += 1
        }
      }
    }, { printBlob: true, database: hegel.Database.disabled })
  })
})
