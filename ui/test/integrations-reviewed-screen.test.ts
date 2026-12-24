import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readViews } from './view-draws.ts'

const buttons = new Map<string, () => void>()
readViews({ 'components/ui/button.tsx': {
  Button: ({ children, onClick, 'aria-label': label }: { children: ReactNode; onClick?: () => void; 'aria-label'?: string }) => {
    if (label && onClick) buttons.set(label, onClick)
    return createElement('button', null, children)
  },
} })
const { IntegrationsScreen } = await import('../src/features/integrations/IntegrationsScreen.tsx')
const { hostStore } = await import('../src/lib/host/client.ts')
const { useView } = await import('../src/app/view-store.ts')

test('a reviewed external screen opens from Settings → Integrations', () => {
  const screen = { integration: 'studio', id: 'workbook', label: 'Workbook', line: 'Daily study', keywords: [], url: `http://127.0.0.1:5188/reviewed-window/${'a'.repeat(64)}#workbook` }
  hostStore.setState({ reviewedScreens: [screen] })
  useView.setState({ screen: 'integrations' })

  renderToStaticMarkup(createElement(IntegrationsScreen))
  const open = buttons.get('Open Workbook')
  assert.ok(open, 'the full integrations list must offer the registered screen')
  open()
  assert.equal(useView.getState().screen, 'workbook')
})

test('pinned reviewed screens follow Work in registration order, including during a window upgrade', async () => {
  const { screens, inMenu } = await import('../src/app/screens.ts')
  const screen = (id: string) => ({ integration: id, id, label: id, line: id, keywords: [], url: `http://127.0.0.1:5188/reviewed-window/${'c'.repeat(64)}#${id}` })
  // An already-running host may still send the old placement hint until its next restart.
  const legacy = { ...screen('board'), placement: 'top' }
  hostStore.setState({ reviewedScreens: [screen('study'), legacy] })
  try {
    const menu = screens().filter(s => inMenu(s.id)).map(s => s.id)
    assert.deepEqual(menu.slice(-2), ['study', 'board'])
    assert.ok(menu.indexOf('study') > menu.indexOf('work'))
    assert.equal(inMenu('study', ['study']), false)
  } finally { hostStore.setState({ reviewedScreens: [] }) }
})

test('only a user click in the active frame can open an exact durable', async () => {
  const { durableTarget, markFor } = await import('../src/integration/agent-links.ts')
  const own = {} as MessageEventSource
  const data = {type:'hobkin:open-durable', id:'aaabbbcc'}
  const rows = [{id:'aaabbbcc'}]
  assert.equal(durableTarget({source:own,data}, own, true, rows), 'hobkin:aaabbbcc')
  assert.equal(durableTarget({source:own,data}, own, false, rows), null)
  assert.equal(durableTarget({source:null,data}, own, true, rows), null)
  assert.equal(durableTarget({source:own,data}, own, true, []), null)
  assert.equal(markFor('aaabbbcc','none',[]), undefined)
  const ears = markFor('aaabbbcc','ears',[])
  assert.ok(ears?.startsWith('data:image/svg+xml,'))
  assert.notEqual(ears, markFor('aaabbbcd','ears',[]))
  assert.notEqual(ears, markFor('aaabbbcc','sprout',[]))
})

test('a reviewed screen drafts in the composer only from its own frame, with a trimmed, capped hobkin:ask', async () => {
  const { askFromFrame } = await import('../src/integration/screens.ts')
  const own = {} as MessageEventSource
  const other = {} as MessageEventSource
  assert.equal(askFromFrame({ source: own, data: { type: 'hobkin:ask', text: '  Plan my week  ' } }, own), 'Plan my week')
  assert.equal(askFromFrame({ source: own, data: { type: 'hobkin:ask', text: 'x'.repeat(1500) } }, own)?.length, 1000)
  assert.equal(askFromFrame({ source: other, data: { type: 'hobkin:ask', text: 'Plan' } }, own), null)
  assert.equal(askFromFrame({ source: null, data: { type: 'hobkin:ask', text: 'Plan' } }, own), null)
  assert.equal(askFromFrame({ source: own, data: { type: 'hobkin:send', text: 'Plan' } }, own), null)
  assert.equal(askFromFrame({ source: own, data: { type: 'hobkin:ask', text: 4 } }, own), null)
  assert.equal(askFromFrame({ source: own, data: { type: 'hobkin:ask', text: '   ' } }, own), null)
  assert.equal(askFromFrame({ source: own, data: 'hobkin:ask' }, own), null)
})
