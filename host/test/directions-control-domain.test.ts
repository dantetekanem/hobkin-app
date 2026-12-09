import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, mkdirSync, renameSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readDirections, saveDirections } from '../src/directions.ts'
import { OperatorHome } from '../src/operator-home.ts'

const fixture = (t: TestContext) => {
  const outer = mkdtempSync(join(tmpdir(), 'hobkin-directions-control-'))
  t.after(() => rmSync(outer, { recursive: true, force: true }))
  const root = join(outer, 'data-root'); mkdirSync(root)
  writeFileSync(join(root, 'AGENTS.md'), 'Synthetic\n')
  return {outer, root, file:join(root, 'AGENTS.md')}
}

test('two editors starting at the same known version cannot save successively', t => {
  const {root,file} = fixture(t)
  const first = readDirections(root), second = readDirections(root)
  assert.equal(saveDirections(root,{version:first.version,text:'First\r\n'}).saved,true)
  assert.equal(saveDirections(root,{version:second.version,text:'Second\n'}).saved,false)
  assert.equal(readFileSync(file,'utf8'),'First\r\n')
})

test('source root replacement is refused even if the directions hash still matches',t => {
  const {outer,root,file} = fixture(t)
  const authority = new OperatorHome(); authority.pin(root,root)
  assert.ok(authority.current(root,root))
  const opened = readDirections(root)
  renameSync(root,join(outer,'old')); mkdirSync(root)
  writeFileSync(file,opened.text)
  assert.throws(()=>saveDirections(root,{version:opened.version,text:'Never publish'},()=>!!authority.current(root,root)),/home is unavailable/)
  assert.equal(readFileSync(file,'utf8'),opened.text)
  assert.equal(readFileSync(join(outer,'old','AGENTS.md'),'utf8'),opened.text)
})
