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
