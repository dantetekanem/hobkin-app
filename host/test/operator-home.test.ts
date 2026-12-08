import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { OperatorHome } from '../src/operator-home.ts'

test('a host pins its original directories, not the name of a folder supplied by a later request', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-operator-home-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home'), alias = join(dir, 'alias'), other = join(dir, 'other')
  mkdirSync(home, { mode: 0o700 }); mkdirSync(other, { mode: 0o700 }); symlinkSync(home, alias)
  const seat = new OperatorHome()
  assert.equal(seat.current(alias, alias), null, 'reads cannot select the home before startup')
  seat.pin(alias, alias)
  assert.deepEqual(seat.current(home, alias), { home, dataRoot: home })
  assert.equal(seat.current(home, other), null, 'a different data directory cannot be selected')
  chmodSync(home, 0o777)
  assert.equal(seat.current(home, home), null)
  chmodSync(home, 0o700)
  renameSync(home, join(dir, 'original')); mkdirSync(home, { mode: 0o700 })
  assert.equal(seat.current(alias, alias), null, 'replacement at the original path is not the admitted directory')
  seat.pin(home, home)
  assert.equal(seat.current(home, home), null, 'startup selection cannot be repeated')
  const unavailable = new OperatorHome()
  unavailable.pin(null, home); unavailable.pin(home, home)
  assert.equal(unavailable.current(home, home), null, 'missing original admission stays unavailable')
})
