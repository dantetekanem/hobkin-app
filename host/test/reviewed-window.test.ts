import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { reviewedDigest } from '../src/reviewed-source.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'
import { installPage } from '../../scripts/perf/window/dom.ts'
import { partScreen } from '../../ui/src/integration/screens.ts'
import { hostStore } from '../../ui/src/lib/host/client.ts'
import { applyHostMessage } from '../../ui/src/lib/host/state.ts'

test('a reviewed screen inherits appearance without receiving private theme photos or window state', async () => {
  const { readScreenAppearance, applyScreenAppearance } = await import('../../shared/integration/screen-appearance.ts')
  const { document } = installPage()
  const source = document.createElement('div') as unknown as HTMLElement
  const target = document.createElement('div') as unknown as HTMLElement
  source.classList.add('dark')
  source.setAttribute('data-type', 'inter')
  source.setAttribute('data-font-size', 'large')
  source.setAttribute('data-palette', 'custom')
  source.style.setProperty('--hb-custom-accent', '#ffbb00')
  source.style.setProperty('--hb-bg-image', 'url(private-photo)')
  const appearance = readScreenAppearance(source)
  assert.ok(!JSON.stringify(appearance).includes('private-photo'))
  applyScreenAppearance(target, appearance)
  assert.ok(target.classList.contains('dark'))
  assert.equal(target.getAttribute('data-type'), 'inter')
  assert.equal(target.getAttribute('data-font-size'), 'large')
  assert.equal(target.style.getPropertyValue('--hb-custom-accent'), '#ffbb00')
  source.removeAttribute('data-palette')
  source.style.removeProperty('--hb-custom-accent')
  applyScreenAppearance(target, readScreenAppearance(source))
  assert.equal(target.getAttribute('data-palette'), null)
  assert.equal(target.style.getPropertyValue('--hb-custom-accent'), '')
})

test('a reviewed React screen is discovered, renders its own command result, and needs fresh review after an edit', async t => {
  const folder = join(temporaryDirectory(t), 'paper')
  mkdirSync(folder)
  writeFileSync(join(folder, 'integration.ts'), `export default {id:'paper',name:'Paper',line:'',screens:[{id:'paper',label:'Paper',line:'',keywords:[]}],commands:{'paper.read':{description:'Read',runs:'host',args:{type:'object',additionalProperties:false}}}}`)
  writeFileSync(join(folder, 'host.ts'), `export default () => ({handlers:{'paper.read':()=>'A folded crane'}})`)
  writeFileSync(join(folder, 'window.tsx'), `import {useEffect,useState} from 'react'; import {runnerFor} from '@/integration/commands.ts'; import manifest from './integration.ts'; const run=runnerFor()(manifest); function Paper(){const [value,set]=useState(''); useEffect(()=>{run('paper.read').then(set)},[]);return <strong>{value}</strong>} export default {manifest,screens:[{id:'paper',component:Paper}]}`)
  execFileSync(process.execPath, ['scripts/integration-window.ts', folder], { stdio: 'pipe' })
  const previous = process.env.HOBKIN_REVIEWED_INTEGRATIONS
  afterTest(t, () => { if (previous === undefined) delete process.env.HOBKIN_REVIEWED_INTEGRATIONS; else process.env.HOBKIN_REVIEWED_INTEGRATIONS = previous })
  process.env.HOBKIN_REVIEWED_INTEGRATIONS = JSON.stringify([{ folder, sha256: reviewedDigest(folder), screens: true }])
  const discover = async () => {
    const client = await Client.connect(await hostFor(t))
    afterTest(t, () => client.close())
    await client.until(view => view.hello)
    hostStore.setState(s => applyHostMessage(s, client.view.hello!))
    return partScreen('paper')
  }
  const screen = await discover()
  assert.ok(screen)
  const frame = renderToStaticMarkup(createElement(screen.component))
  assert.match(frame, /sandbox="allow-scripts"/)
  const url = frame.match(/src="([^"]+)"/)![1]!
  writeFileSync(join(folder, 'reviewed-window/window.js'), 'changed')
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-security-policy')!, /default-src 'none'/)
  assert.match(response.headers.get('content-security-policy')!, /(?:^|; )font-src data:(?:;|$)/, 'a reviewed bundle may embed the desktop fonts but not load a font from the network')
  const script = (await response.text()).match(/<script>([\s\S]+)<\/script>/)![1]!
  // Execute only this test's compiled component, using ReactDOM and the project's in-memory DOM. No browser or live home.
  const page = installPage()
  const request = (target: string | URL, init?: RequestInit) => fetch(target, { ...init, headers: {origin:'null'} })
  const guest = { document: page.document, location: new URL(url), fetch: request, setTimeout, clearTimeout, queueMicrotask, console, Uint8Array, performance, HTMLIFrameElement: class {} }
  runInNewContext(script, { ...guest, window: guest, self: guest })
  await t.waitFor(() => assert.ok(page.document.body.textContent.includes('A folded crane')), {timeout:3000})
  const post = (body: object) => request(url, {method:'POST', body: JSON.stringify(body)})
  assert.equal((await post({name:'history.list'})).status, 403)
  assert.equal((await post({name:'paper.read',args:{unexpected:true}})).status, 400)
  assert.equal(await discover(), undefined)
})
