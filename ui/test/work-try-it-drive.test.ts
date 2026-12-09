import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleWork } from '../src/features/work/sample.ts'
import { openTryItMenu, readTryItReceipt, tryItSelection, tryItVersion } from '../src/features/work/try-it-drive.ts'

const drawn = (node: Element | null | undefined): node is HTMLElement => !!node
const asNode = (attributes: Record<string,string>, children: Record<string,unknown[]> = {}, textContent = '') => ({
  getAttribute: (name:string) => attributes[name] ?? null,
  closest: () => null,
  querySelectorAll: (selector:string) => children[selector] ?? [],
  querySelector: (selector:string) => children[selector]?.[0] ?? null,
  textContent,
}) as unknown as HTMLElement

test('exact Try it selection excludes duplicate and goal cards, and changes when its head changes', () => {
  const work = sampleWork()
  const card = work.finished.flatMap(group=>group.changes).find(card=>work.projects.some(p=>p.slug===card.slug && p.kind!=='goal'))!
  const expected = tryItSelection(work,card.key)
  assert.equal(expected,tryItVersion(card))
  const next = {...work,finished:work.finished.map(group=>({...group,changes:group.changes.map(c=>c.key===card.key?{...c,head:'new-head'}:c)}))}
  assert.notEqual(tryItSelection(next,card.key),expected)
  const other = {...work,projects:work.projects.map(p=>p.slug===card.slug?{...p,kind:'goal' as const}:p)}
  assert.equal(tryItSelection(other,card.key),undefined)
  assert.equal(tryItSelection({...work,finished:[...work.finished,...work.finished]},card.key),undefined)
})

test('only its exact mounted more-menu and guide sheet can prove Try it; never the guide request button', () => {
  const key='api:item', expected='exact-version'
  const trigger=asNode({'data-work-try-menu':key,'aria-expanded':'false'})
  const choice=asNode({'data-work-try-item':key})
  const popup=asNode({'data-work-try-popup':key},{'[data-work-try-item]':[choice]})
  const row=asNode({}, {'[data-work-try-menu]':[trigger]})
  const clicked: unknown[]= []
  let marked=false
  const click=(node:HTMLElement,before?:()=>void)=>{before?.();clicked.push(node);return true}
  const before=()=>{marked=true}
  const page = (popups: unknown[], sheets: unknown[]=[])=>asNode({}, {'[data-work-try-popup]':popups, '[data-work-try-key]':sheets}) as unknown as Document
  assert.equal(openTryItMenu(page([]),row,key,click,before),false)
  assert.deepEqual(clicked,[trigger]); assert.equal(marked,false)
  assert.equal(openTryItMenu(page([popup]),row,key,click,before),true)
  assert.deepEqual(clicked,[trigger,choice]); assert.equal(marked,true)
  const sheet=(state:string,version=expected,slug='api')=> {
    const lines=asNode({}, {},'Not run yet\nFrom README.md')
    const panel=asNode({'data-work-try-version':version,'data-work-try-guide':state,'data-work-try-guide-slug':slug},{'[data-work-try-run-lines]':[lines]})
    return asNode({'data-work-try-key':key},{'[data-work-try-version]':[panel]})
  }
  const inspect=(sheets:unknown[])=>readTryItReceipt(page([],sheets),key,expected,drawn,()=>true)
  assert.equal(inspect([sheet('reading')]),false)
  assert.equal(inspect([sheet('read','stale')]),false)
  assert.equal(inspect([sheet('read',expected,'another')]),false)
  assert.equal(inspect([sheet('read'),sheet('read')]),false)
  assert.equal(inspect([sheet('read')]),true)
  assert.equal(inspect([sheet('failed')]),true,'visible unavailable status is still exact read evidence')
  assert.deepEqual(clicked,[trigger,choice])
})
