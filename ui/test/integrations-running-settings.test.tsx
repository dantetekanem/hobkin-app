import assert from 'node:assert/strict'
import { test, mock } from 'node:test'
import { mountView, passing, readViews } from './view-draws.ts'
import { fixturePart } from './integration-fixture.ts'
import { setWindowParts } from '../src/integration/registry.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { inMenu } from '../src/app/screens.ts'
import { useSettings } from '../src/features/settings/store.ts'
import { HostConnection } from '../src/lib/host/connection.ts'

const reveal = { ...await import('../src/app/Reveal.tsx') }
const switchModule = { ...await import('../src/components/ui/switch.tsx') }
readViews({ 'app/Reveal.tsx': { ...reveal, Hero: passing }, 'components/ui/switch.tsx': { Switch: (props: { checked: boolean; onCheckedChange(value: boolean): void; 'aria-label': string; disabled?: boolean }) =>
  <button role="switch" aria-label={props['aria-label']} aria-checked={props.checked ? 'true' : 'false'} disabled={props.disabled} onClick={() => props.onCheckedChange(!props.checked)} /> } })
const { InstalledIntegrations } = await import('../src/features/integrations/InstalledIntegrations.tsx')
const entry = (id: string, running: boolean) => ({ id, name: id === 'github' ? 'Forge' : 'Background reader', line: 'Data from the host', running })

test('Settings can resume installed parts without mounting them and never claims a rejected change', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const before = hostStore.getState()
  const oldPins = useSettings.getState().screensOutOfMenu
  const run = mock.method(HostConnection.prototype, 'command', async () => { throw Error('Could not save this choice') })
  setWindowParts([{ ...fixturePart, card: () => <p>Live card actions</p> }])
  useSettings.setState({ screensOutOfMenu: ['github'] })
  const catalog = [entry('github', false), entry('reader', true)]
  hostStore.setState({ home: '/fixture', link: 'open', owner: { state: 'live', limits: { images: 0, imageBytes: 0 } }, snapshotReady: true, integrationCatalog: catalog, reviewedScreens: [] })
  const mounted = await mountView(() => <InstalledIntegrations still />)
  const all = (node: typeof mounted.container): (typeof mounted.container)[] => [node, ...node.childNodes.flatMap(all)]
  const switches = () => all(mounted.container).filter(n => n.attributes.role === 'switch')
  try {
    assert.equal(switches().length, 2, 'includes a headless integration')
    assert.doesNotMatch(mounted.container.textContent, /Live card actions/)
    const resume = switches().find(n => n.attributes['aria-label']?.includes('Forge'))!
    assert.equal(resume.attributes['aria-checked'], 'false')
    await mounted.change(() => resume.click())
    assert.deepEqual(run.mock.calls[0]?.arguments, ['integrations.setRunning', { id: 'github', running: true }])
    assert.match(mounted.container.textContent, /Could not save this choice/)
    assert.doesNotMatch(mounted.container.textContent, /Live card actions/)
    await mounted.change(() => hostStore.setState({ integrationCatalog: [entry('github', true), entry('reader', true)] }))
    assert.match(mounted.container.textContent, /Live card actions/)
    assert.equal(switches().find(n => n.attributes['aria-label']?.includes('Forge')), resume, 'the focused switch survives the transition')
    assert.equal(resume.attributes['aria-checked'], 'true')
    assert.equal(inMenu('github', useSettings.getState().screensOutOfMenu), false, 'resuming does not repin')
    await mounted.change(() => hostStore.setState({ link: 'lost' }))
    assert.notEqual(resume.attributes.disabled, undefined, 'a retained catalog is not a connected runtime')
    await mounted.change(() => resume.click())
    assert.equal(run.mock.callCount(), 1)
    await mounted.change(() => hostStore.setState({ integrationCatalog: undefined }))
    assert.equal(switches().some(n => n.attributes['aria-label']?.startsWith('Run ')), false, 'older hosts cannot change runtime state')
  } finally {
    await mounted.unmount()
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
    run.mock.restore()
    hostStore.setState(before, true)
    useSettings.setState({ screensOutOfMenu: oldPins })
    readViews({ 'app/Reveal.tsx': reveal, 'components/ui/switch.tsx': switchModule })
    setWindowParts([])
  }
})
