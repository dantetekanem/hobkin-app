import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { verifyProofCoverage } from '../src/proof-coverage.ts'

const spec = '_specs/123-demo/spec.md'
const manifest = '_specs/123-demo/proof-coverage.json'
const model = '_specs/tla/switch/Switch.tla'
const cfg = model.replace('.tla', '.cfg')
const tests = 'test/switch.test.mjs'
const implementation = 'switch.mjs'
const acceptance = 'Switch accepts only allowed values.'
const criterion = { id: 'A1', acceptance, models: [{ path: model, actions: ['Switch'], properties: ['Safe'], theorems: ['Safety'] }], implementation: [implementation], positive: [{path: tests, name: 'positive trace'}], negative: [{path: tests, name: 'negative incompatible'}] }
const verdict = { id: 'A1', correspondence: 'Switch accepts value 1 at the real entry point.', boundary: 'This switch has no shared state.', negative: 'The real entry point rejects 2.' }
const ask = async () => JSON.stringify({ verified: true, criteria: [verdict] })
const document = `---\n{"id":"123-demo","depends":[]}\n---\n## Acceptance\n\n- A1. ${acceptance}\n\n## Proof\n`

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'proof-coverage-'))
  t.after(() => rmSync(cwd, {recursive: true, force: true}))
  const git = (...args: string[]) => execFileSync('git', args, {cwd, encoding:'utf8'}).trim()
  const write = (path:string, text:string) => { mkdirSync(dirname(join(cwd,path)), {recursive:true}); writeFileSync(join(cwd,path),text) }
  git('init','-q'); git('config','user.email','example@example.com'); git('config','user.name','Example')
  write(spec, document)
  write(implementation, 'export const allowed = value => value === 1\n')
  const commit = () => {git('add','.');git('commit','-qm','fixture');return git('rev-parse','HEAD')}
  const base = commit()
  write(manifest, JSON.stringify({version:1, criteria:[criterion]}))
  write(model, '---- MODULE Switch ----\nSwitch == TRUE\nSafe == TRUE\nTHEOREM Safety == Safe\n====')
  write(cfg, 'INVARIANT Safe')
  write(tests, "import test from 'node:test'; import assert from 'node:assert/strict'; import {allowed} from '../switch.mjs'; test('positive trace',()=>assert.equal(allowed(1),true)); test('negative incompatible',()=>assert.equal(allowed(2),false));")
  const head = commit()
  return {cwd,base,head,paths:[manifest, model, cfg, tests],write,commit}
}

test('a first contract on an existing numbered spec supplies committed sources and two passing real case receipts to native review', async t => {
  const f = fixture(t)
  let prompt = ''
  const result = await verifyProofCoverage({...f,ask: async evidence => { prompt = evidence; return ask() }})
  assert.deepEqual(result,{spec,models:[model],tests:[tests]})
  assert.match(prompt,/value === 1/); assert.match(prompt,/ok 1 - positive trace/); assert.match(prompt,/ok 2 - negative incompatible/)
})

for (const [reason, file, replacement] of [
  ['weakened acceptance', spec, document.replace(acceptance,'Switch accepts values.')],
  ['undeclared criterion', spec, document.replace('## Proof','- A2. Boundary holds.\n\n## Proof')],
  ['production diff', implementation, 'export const allowed = () => true\n'],
  ['missing negative case', tests, "import test from 'node:test'; test('positive trace',()=>{});"],
  ['another regression in the same suite', tests, "import test from 'node:test'; test('positive trace',()=>{}); test('negative incompatible',()=>{}); test('other case',()=>{throw Error('regression')});"],
  ['failing negative control', tests, "import test from 'node:test'; test('positive trace',()=>{}); test('negative incompatible',()=>{throw Error('wrong transition')});"],
] as const) test(`rejects ${reason} without consulting the reviewer`, async t => {
  const f = fixture(t)
  f.write(file, replacement)
  let asked = false
  assert.equal(await verifyProofCoverage({...f,head:f.commit(),paths:[...new Set([...f.paths,file])],ask:async()=>{asked=true;return ask()}}),undefined)
  assert.equal(asked,false)
})

test('an incomplete semantic decision, dirty checkout or mismatched diff never grants coverage', async t => {
  const f = fixture(t)
  for (const criteria of [[], ['A1'], [verdict, verdict], [{...verdict, negative:''}]]) {
    assert.equal(await verifyProofCoverage({...f,ask:async()=>JSON.stringify({verified:true,criteria})}),undefined)
  }
  assert.equal(await verifyProofCoverage({...f,paths:[manifest],ask}),undefined)
  f.write(tests,'dirty')
  assert.equal(await verifyProofCoverage({...f,ask}),undefined)
})
