import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { CLAUDE_CODE_DEFAULTS, CLAUDE_CODE_INSTALL_URL } from '#shared/protocol/claude-code.ts'
import type { ProviderAccess } from '#shared/protocol/models.ts'
import { mountView, readViews } from './view-draws.ts'

const providers: ProviderAccess[] = [
  { id: 'openai', name: 'OpenAI', connected: true, connectedBy: 'key' },
  { id: 'anthropic', name: 'Anthropic', connected: true, connectedBy: 'sign-in' },
  { id: 'gemini', name: 'Gemini', connected: false },
]
const claude = {
  status: { installed: false, version: null, signedIn: null, authMethod: null, plan: null },
  settings: CLAUDE_CODE_DEFAULTS,
}
const opened: unknown[][] = []

readViews({
  'features/settings/SettingsScreen.tsx': {
    Tile: ({ name, value, children }: { name: string; value: ReactNode; children: ReactNode }) => createElement(
      'section',
      { 'aria-label': name },
      createElement('header', null, createElement('h2', null, name), createElement('p', null, value)),
      children,
    ),
  },
  'components/ui/button.tsx': {
    Button: (props: Record<string, unknown> & { children?: ReactNode }) => createElement(
      'button',
      props as ButtonHTMLAttributes<HTMLButtonElement>,
      props.children,
    ),
  },
  'lib/host/hooks.ts': { useModels: () => ({ providers, sample: true }), useHost: (select: (state: unknown)=>unknown) => select({home:null,epoch:0,link:'none',snapshotReady:false,models:null}) },
  'lib/host/client.ts': { runCommand: (...args: unknown[]) => { opened.push(args); return Promise.resolve() } },
  'features/settings/claude-code-store.ts': { useReadClaudeCode: () => claude, useClaudeCode: (select: (state:unknown)=>unknown) => select({state:claude}) },
  'features/settings/antigravity-store.ts': { useReadAntigravity: () => null, useAntigravity: (select:(state:unknown)=>unknown) => select({state:null}) },
})

const { SubscriptionsTile } = await import('../src/features/settings/SubscriptionsTile.tsx')
type Node = Awaited<ReturnType<typeof mountView>>['container']
const nodes = (root: Node, tag: string): Node[] => root.tagName === tag ? [root] : root.childNodes.flatMap((child) => nodes(child, tag))
const button = (root: Node, label: string) => nodes(root, 'BUTTON').find((item) => item.attributes['aria-label'] === label)

test('Subscriptions keeps its summary visible and only puts rows in the keyboard walk while expanded', async () => {
  opened.length = 0
  const view = await mountView(() => createElement(SubscriptionsTile))
  try {
    assert.match(view.container.textContent, /Sample values/)
    assert.equal(nodes(view.container, 'LI').length, 0, 'the panel starts collapsed')
    const collapsedStops = nodes(view.container, 'BUTTON').filter((item) => item.attributes['data-stop'] !== undefined)
    assert.equal(collapsedStops.length, 1, 'only the disclosure is in the keyboard walk while closed')

    const disclosure = button(view.container, 'Show subscription details')!
    assert.ok(disclosure, 'the header affordance is a button')
    assert.equal(disclosure.attributes.type, 'button')
    assert.equal(disclosure.getAttribute('aria-expanded'), 'false')
    assert.ok(disclosure.attributes['aria-controls'])

    await view.change(() => disclosure.click())
    assert.equal(button(view.container, 'Hide subscription details')?.getAttribute('aria-expanded'), 'true')
    assert.deepEqual(nodes(view.container, 'LI').map((item) => item.firstChild?.textContent), ['OpenAI', 'Anthropic', 'Claude Code'])
    const install = nodes(view.container, 'BUTTON').find((item) => item.textContent === 'Get Claude Code')
    assert.ok(install, 'the install action remains available after expanding')
    assert.equal(install.attributes['data-stop'], '')
    await view.change(() => install.click())
    assert.deepEqual(opened, [['system.open', { url: CLAUDE_CODE_INSTALL_URL }]])

    await view.change(() => button(view.container, 'Hide subscription details')!.click())
    assert.equal(nodes(view.container, 'LI').length, 0, 'closing unmounts the rows')
    assert.equal(nodes(view.container, 'BUTTON').filter((item) => item.attributes['data-stop'] !== undefined).length, 1)
  } finally {
    await view.unmount()
  }
})
