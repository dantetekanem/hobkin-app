import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseUiDrive } from 'hobkin/src/cli/ui-drive.mjs'

const parsedAction = (...args:string[]) => { const parsed = parseUiDrive('open',args); assert.ok('action' in parsed); return parsed.action }

test('native report browse grammar is distinct from headless report filtering', () => {
  assert.deepEqual(parseUiDrive('open', ['reports','--inspect','--json']), {action:{kind:'report-browse',op:'list'},json:true})
  assert.deepEqual(parsedAction('reports','--kind','scheduled'), {kind:'report-browse',op:'kind',value:'scheduled'})
  assert.deepEqual(parsedAction('reports','--routine','daily/dream'), {kind:'report-browse',op:'routine',id:'daily/dream'})
  assert.deepEqual(parsedAction('report','exact-a','--fold','2'), {kind:'report-browse',op:'fold',id:'exact-a',fold:2})
  assert.deepEqual(parsedAction('report','exact-a','--discuss'), {kind:'report-browse',op:'discuss',id:'exact-a'})
  assert.throws(() => parseUiDrive('open',['reports','--kind','catch-up']))
  assert.throws(() => parseUiDrive('open',['report','exact-a','--part','full','--close']))
  assert.throws(() => parseUiDrive('open',['reports','--body','search']))
})

test('native kind, category and routine controls invoke the actual mounted filter handlers', async () => {
  const { createElement } = await import('react')
  const { mountView, readViews, stillMotion } = await import('./view-draws.ts')
  readViews({'motion/react':{motion:stillMotion}})
  const { KindChoice, CategoryChoice, RoutineFilterBadge, MarkAllRead } = await import('../src/features/reports/Controls.tsx')
  const calls: unknown[] = []
  const mounted = await mountView(() => createElement('div', null,
    createElement(KindChoice,{kind:'all',counts:{all:45,scheduled:2,done:43,'catch-up':0},onChoose:kind => calls.push(kind)}),
    createElement(CategoryChoice,{category:'work',options:[{value:'work',count:43},{value:'general',count:2}],onChoose:value => calls.push(value)}),
    createElement(RoutineFilterBadge,{label:'Fixture routine',onClear:()=>calls.push('clear routine')}),
    createElement(MarkAllRead,{unread:3,onMarkAll:()=>calls.push('mark all read')})))
  try {
    type Node = typeof mounted.container
    const descendants = (node:Node):Node[] => [node,...node.childNodes.flatMap(descendants)]
    const nodes = descendants(mounted.container)
    const all = nodes.find(node => node.attributes['data-kind'] === 'all')!
    const scheduled = nodes.find(node => node.attributes['data-kind'] === 'scheduled')!
    const work = nodes.find(node => node.attributes['data-category'] === 'work')!
    const routine = nodes.find(node => node.attributes['aria-label'] === 'Show reports from all routines')!
    const markAll = nodes.find(node => 'data-mark-all-read' in node.attributes)!
    assert.equal(all.textContent,'All45')
    assert.equal(scheduled.textContent,'Scheduled2')
    await mounted.change(() => scheduled.click())
    await mounted.change(() => work.click())
    await mounted.change(() => routine.click())
    await mounted.change(() => markAll.click())
    assert.deepEqual(calls,['scheduled',null,'clear routine','mark all read'])
  } finally { await mounted.unmount() }
})
