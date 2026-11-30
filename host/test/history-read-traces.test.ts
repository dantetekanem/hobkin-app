import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { History } from '../src/history.ts'
import { temporaryDirectory } from './support.ts'

test('HistoryRead list and open traces preserve dated conversation files', async (t) => {
  const home = temporaryDirectory(t)
  const folder = join(home, 'sessions')
  mkdirSync(folder)
  const older = 'main-11111111-1111-4111-8111-111111111111.jsonl'
  const newer = 'main-22222222-2222-4222-8222-222222222222.jsonl'
  const ids = [newer, older]
  const dates = [Date.UTC(2026, 10, 2), Date.UTC(2026, 10, 1)]
  for (const [index, id] of ids.entries()) {
    writeFileSync(join(folder, id), JSON.stringify({ type: 'session', timestamp: new Date(dates[index]!).toISOString() }) + '\n')
  }
  const contents = () => ids.map(id => readFileSync(join(folder, id), 'utf8'))
  const before = contents()
  const history = new History(home, () => null)
  const checkList = (rows: { id: string; at: number }[]) => {
    assert.deepEqual(rows.map(({ id, at }) => ({ id, at })), ids.map((id, i) => ({ id, at: dates[i] })))
  }
  const actions = ['list', older, newer]
  for (const a of actions) for (const b of actions) for (const c of actions) {
    for (const action of [a, b, c]) {
      if (action === 'list') checkList((await history.list()).conversations)
      else {
        const opened = await history.open(action)
        assert.equal(opened.id, action)
        assert.equal(opened.at, dates[ids.indexOf(action)])
      }
      assert.deepEqual(contents(), before)
    }
  }
  const rows = (await history.list()).conversations
  assert.throws(() => checkList([...rows].reverse()), assert.AssertionError)
})
