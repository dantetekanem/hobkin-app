import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReactNode } from 'react'
import { parseUiDrive } from 'hobkin/src/cli/ui-drive.mjs'

const parsedAction = (...args:string[]) => { const parsed = parseUiDrive('open',args); assert.ok('action' in parsed); return parsed.action }

test('native report browse grammar is distinct from headless report filtering', () => {
  assert.deepEqual(parseUiDrive('open', ['reports','--inspect','--json']), {action:{kind:'report-browse',op:'list'},json:true})
  assert.deepEqual(parsedAction('reports','--kind','scheduled'), {kind:'report-browse',op:'kind',value:'scheduled'})
  assert.deepEqual(parsedAction('reports','--routine','daily/dream'), {kind:'report-browse',op:'routine',id:'daily/dream'})
  assert.deepEqual(parsedAction('report','exact-a','--fold','2'), {kind:'report-browse',op:'fold',id:'exact-a',fold:2})
  assert.deepEqual(parsedAction('report','exact-a','--discuss'), {kind:'report-browse',op:'discuss',id:'exact-a'})
  assert.deepEqual(parsedAction('reports','--kind','catch-up'), {kind:'report-browse',op:'kind',value:'catch-up'})
  assert.deepEqual(parsedAction('reports','--unread'), {kind:'report-browse',op:'unread'})
  assert.deepEqual(parsedAction('reports','--clear-unread'), {kind:'report-browse',op:'clear-unread'})
  assert.throws(() => parseUiDrive('open',['reports','--kind','briefing']))
  assert.throws(() => parseUiDrive('open',['report','exact-a','--part','full','--close']))
  assert.throws(() => parseUiDrive('open',['reports','--body','search']))
})

test('the mounted list controls say what is chosen and call their own handlers', async () => {
  const { createContext, createElement, useContext } = await import('react')
  const { mountView, passing, readViews, stillMotion } = await import('./view-draws.ts')
  // The menu itself needs a real page, so its parts stand open here: an item calls its group with its value.
  const Choose = createContext<(value: string) => void>(() => {})
  type Part = { value?: string; children?: ReactNode; onValueChange?: (value: string) => void } & Record<string, unknown>
  readViews({
    'motion/react': { motion: stillMotion },
    'components/ui/dropdown-menu.tsx': {
      DropdownMenu: passing,
      DropdownMenuContent: passing,
      DropdownMenuTrigger: ({ children, ...props }: Part) => createElement('button', props, children),
      DropdownMenuRadioGroup: ({ onValueChange, children }: Part) => createElement(Choose.Provider, { value: onValueChange! }, children),
    },
    '@base-ui/react/menu': {
      Menu: {
        RadioItem: ({ value, children }: Part) => { const choose = useContext(Choose); return createElement('button', { 'data-item': value, onClick: () => choose(value!) }, children) },
        RadioItemIndicator: () => null,
      },
    },
  })
  const { CategoryChoice, KindChoice, MarkAllRead, ReadChoice, RoutineFilterBadge } = await import('../src/features/reports/Controls.tsx')
  const calls: unknown[] = []
  const say = (value: unknown) => { calls.push(value) }
  const mounted = await mountView(() => createElement('div', null,
    createElement(ReadChoice,{unreadOnly:false,unread:1203,onChoose:say}),
    createElement(MarkAllRead,{unread:3,onMarkAll:()=>say('mark all read')}),
    createElement(KindChoice,{kind:'scheduled',counts:{all:2802,scheduled:398,done:2229,'catch-up':175},onChoose:say}),
    createElement(CategoryChoice,{category:null,options:[{value:'finances',count:53},{value:'general',count:2}],onChoose:say}),
    createElement(CategoryChoice,{category:null,options:[{value:'finances',count:53}],onChoose:say}),
    createElement(RoutineFilterBadge,{label:'Fixture routine',onClear:()=>say('clear routine')})))
  try {
    type Node = typeof mounted.container
    const descendants = (node:Node):Node[] => [node,...node.childNodes.flatMap(descendants)]
    const nodes = descendants(mounted.container)
    const by = (name: string, value?: string) => nodes.filter(node => value === undefined ? name in node.attributes : node.attributes[name] === value)
    assert.equal(by('data-show','unread')[0]!.textContent,'Unread1,203')
    assert.deepEqual(by('data-report-menu').map(node => [node.attributes['data-report-menu'],node.textContent,node.attributes['aria-label']]),
      [['kind','Routines','Type: Routines'],['category','All categories','Category: All categories']], 'one category alone leaves nothing to choose')
    assert.deepEqual(by('data-item').map(node => node.textContent),
      ['Everything2,802','Routines398','Work2,229','Catch-ups175','All categories','Finances53','General2'])
    for (const [name, value] of [['data-show','unread'],['data-show','all'],['data-item','catch-up'],['data-item','finances'],['data-item',''],['aria-label','Show reports from all routines'],['data-mark-all-read',undefined]] as const) await mounted.change(() => by(name,value)[0]!.click())
    assert.deepEqual(calls,[true,false,'catch-up','finances',null,'clear routine','mark all read'])
  } finally { await mounted.unmount() }
})
