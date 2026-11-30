import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { backupName, listBackups, pruneBackups } from '../src/backup.ts'

test('ordinary pruning preserves the newest three restore copies independently of the limit', () => {
  const verify = (prune: typeof pruneBackups) => {
    for (const limit of [0, 1, 2]) {
      for (const safety of [0, 1, 2, 3, 4]) {
        const folder = mkdtempSync(join(tmpdir(), 'backup-retention-'))
        try {
          const now = Date.UTC(2026, 10, 12)
          const ordinary = Array.from({ length: 4 }, (_, i) => backupName(now + i * 2000))
          const restore = Array.from({ length: safety }, (_, i) => backupName(now + i * 2000 + 1000, '-before-restore'))
          for (const name of [...ordinary, ...restore]) writeFileSync(join(folder, name), 'fixture')
          prune(folder, limit)
          assert.deepEqual(listBackups(folder).map(({ name }) => name).sort(), [
            ...ordinary.slice(-Math.max(1, limit)), ...restore.slice(-3),
          ].sort())
        } finally {
          rmSync(folder, { recursive: true, force: true })
        }
      }
    }
  }
  verify(pruneBackups)
  assert.throws(() => verify((folder, limit) => {
    const removed = pruneBackups(folder, limit)
    const newestSafety = listBackups(folder).find(({ name }) => name.endsWith('-before-restore.zip'))
    if (newestSafety) rmSync(join(folder, newestSafety.name))
    return removed
  }), assert.AssertionError)
})
