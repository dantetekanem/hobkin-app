import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { selectedTeamsSlotPackage } from '../src/teams-slot-runtime.ts'

function fixture(t: { after(fn: () => void): void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'teams-slot-runtime-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const install = (folder: string, name: string, marker: boolean) => {
    const packageRoot = join(root, folder)
    const entry = join(packageRoot, 'extensions', 'index.ts')
    mkdirSync(join(packageRoot, 'extensions'), { recursive: true })
    writeFileSync(entry, 'throw Error("Inspection must not load the extension")\n')
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name, pi: { extensions: ['extensions/index.ts'], ...(marker ? { externalHarnesses: ['agy-acp-v1'] } : {}) } }))
    return { entry, packageRoot }
  }
  return { root, install }
}

test('capability uses the exact selected Teams extension, not a different installation of the package', async t => {
  const { root, install } = fixture(t)
  const stock = install('stock-teams', 'pi-extended-teams', false)
  const native = install('native-teams', 'pi-extended-teams', true)
  const other = install('lookalike', 'other-extension', true)
  assert.equal(await selectedTeamsSlotPackage(root, async () => [stock.entry, other.entry]), stock.packageRoot)
  assert.equal(await selectedTeamsSlotPackage(root, async () => [other.entry]), undefined)
  assert.equal(await selectedTeamsSlotPackage(root, async cwd => { assert.equal(cwd, root); return [native.entry] }), native.packageRoot)
  assert.equal(await selectedTeamsSlotPackage(root, async () => [stock.entry, native.entry]), undefined)
  assert.equal(await selectedTeamsSlotPackage(root, async () => { throw Error('unavailable') }), undefined)
})
