import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { PiExtensions, type PiExtension, type PiPackageInfo } from '../src/pi-extensions.ts'
import { piExtensionSource } from '../src/pi-resources.ts'
import { piFolder, npmPackage, piPackage, writeSettings, readSettings } from './pi-folder.ts'
import { isExtensionsDriveAction, isExtensionsDriveView, matchesExtensionsDrive, parseExtensionsDrive } from '../../packages/hobkin/src/cli/extensions-command.mjs'

const original: PiExtension = { path: '/synthetic/agent/extensions/shared.ts', name: 'shared.ts', file: '/synthetic/agent/extensions/shared.ts', enabled: true, from: 'package', package: 'npm:original' }
const pkg: PiPackageInfo = {source:'npm:original', name:'original', kind:'npm', version:'1.0', folder:'/synthetic/agent/extensions', installed:true, pinned:false, skills:0}
const expected = { from: original.from, package: original.package, on: true, version:'1.0' }

test('cached reads do not check or discover; stale and foreign instances cannot toggle', async () => {
  let entries = [original], packages=[pkg], reads = 0, checks = 0, writes = 0
  const service = new PiExtensions({ source: async () => ({
    settingsPath: '/synthetic/agent/settings.json',
    list: async () => { reads++; return { packages, extensions: entries, problems: [] } },
    updates: async () => { checks++; return ['npm:original'] },
    setEnabled: async (path,on,identity) => {
      assert.equal(path,original.path); assert.deepEqual(identity,expected)
      writes++; entries=entries.map(entry=>({...entry,enabled:on}))
    },
  }) })
  assert.equal(service.state.readAt, null)
  const catalog=await service.refresh()
  assert.equal(service.state,catalog)
  assert.equal(reads, 1)
  assert.equal(checks, 0)
  assert.equal(service.state.error, null)
  entries = [{ ...original, package: 'npm:replacement' }]
  await assert.rejects(service.turnOff(original.path, expected))
  await assert.rejects(service.turnOff('/foreign/extensions/shared.ts'))
  entries=[original]; packages=[{...pkg,version:'2.0'}]
  await assert.rejects(service.turnOff(original.path,expected))
  assert.equal(writes, 0)
  packages=[pkg]
  const checked=await service.checkUpdates()
  assert.equal(checks,1)
  assert.equal(checked.packages[0]?.update,'available')
  const saved=await service.turnOff(original.path,expected)
  assert.equal(writes,1)
  assert.equal(saved.packages[0]?.extensions[0]?.on,false)
  packages=[{...pkg,version:'2.0'}]
  assert.equal((await service.refresh()).packages[0]?.update,null,'a different installed version is not covered by an old check')
  assert.equal(checks,1)
})

test('only the selected synthetic Pi root supplies the write target; discovery skips missing packages',async t=>{
  const {root,agentDir}=piFolder(t)
  const other=join(root,'other-agent')
  mkdirSync(other,{recursive:true})
  const installed=npmPackage(agentDir,'example',{version:'1.0.0',extensions:['index.ts']})
  const foreign=npmPackage(other,'example',{version:'1.0.0',extensions:['index.ts']})
  const local=piPackage(join(root,'local'),'local',{version:'3.0.0',extensions:['same.ts']})
  const gitSource='git:example.invalid/fixture/extension'
  const gitFolder=piPackage(join(agentDir,'git','example.invalid','fixture','extension'),'git-example',{version:'4.1.0',extensions:['index.ts']})
  // No checkout or git invocation: Pi resolves the invented installed folder directly.
  // A nonexistent npm command proves discovery needs neither a package process nor a registry.
  writeSettings(agentDir,{npmCommand:[join(root,'never-execute')],packages:['npm:example','npm:missing',local,gitSource]})
  writeSettings(other,{packages:['npm:example']})
  const service=new PiExtensions({source:()=>piExtensionSource({agentDir,cwd:agentDir})})
  const listed=await service.refresh()
  assert.equal(listed.error,null)
  assert.deepEqual(listed.packages.map(p=>[p.kind,p.version,p.installed]),[['npm','1.0.0',true],['npm',null,false],['local','3.0.0',true],['git','4.1.0',true]])
  assert.equal(listed.packages.at(-1)?.extensions[0]?.path,join(gitFolder,'index.ts'))
  assert.equal(listed.updates.checkedAt,null)
  assert.ok(listed.builtIn.some(row=>row.path.startsWith('builtin:')))
  const exact=join(installed,'index.ts')
  const identity={from:'package' as const,package:'npm:example',version:'1.0.0',on:true}
  await assert.rejects(service.turnOff(join(foreign,'index.ts'),identity))
  const saved=await service.turnOff(exact,identity)
  assert.equal(saved.packages[0]?.extensions[0]?.on,false)
  assert.deepEqual(readSettings(other).packages,['npm:example'])
  assert.deepEqual(readSettings(agentDir).packages,[{source:'npm:example',extensions:['-index.ts']},'npm:missing',local,gitSource])
  writeFileSync(join(installed,'package.json'),JSON.stringify({name:'example',version:'2.0.0',pi:{extensions:['./index.ts']}}))
  await assert.rejects(service.turnOn(exact,{...identity,on:false}))
})

test('closed CLI contract only accepts exact discovered path or source and no confirmation flag',async()=>{
  assert.deepEqual(parseExtensionsDrive('extensions',['--help']),{help:true})
  assert.deepEqual(parseExtensionsDrive('extensions',['show',original.path,'--json']),{action:{kind:'extensions-drive',op:'show',path:original.path},json:true})
  assert.deepEqual(parseExtensionsDrive('open',['extensions','--package','npm:original']),{action:{kind:'extensions-drive',op:'open',source:'npm:original'},json:false})
  assert.throws(()=>parseExtensionsDrive('extensions',['disable','shared.ts']))
  assert.throws(()=>parseExtensionsDrive('extensions',['disable',original.path,'--confirm']))
  assert.equal(isExtensionsDriveAction({kind:'extensions-drive',op:'install',source:'npm:original'}),false)
  const service=new PiExtensions({source:async()=>({settingsPath:'/synthetic/pi/settings.json',list:async()=>({packages:[pkg],extensions:[original],problems:[]}),setEnabled:async()=>{},updates:async()=>[]})})
  const catalog=await service.refresh()
  const action={kind:'extensions-drive',op:'disable',path:original.path}
  const view={screen:'extensions',revision:1,visible:true,focus:null,overlay:null,overlayStack:[],selection:null,extensionsDrive:{op:'disable',status:'awaiting-user',catalog,selection:{path:original.path},persisted:false,takesEffect:'next-engine-reload'}}
  assert.equal(isExtensionsDriveView(view),true)
  assert.equal(matchesExtensionsDrive(action,view),true)
  assert.equal(matchesExtensionsDrive({...action,path:'/foreign/'+original.name},view),false)
  assert.equal(isExtensionsDriveView({...view,extensionsDrive:{...view.extensionsDrive,persisted:true}}),false)
})

test('extension CLI accepts qualified resource identifiers in synthetic catalog selections', () => {
  for (const path of ['/synthetic/extensions/fixture.ts', 'C:\\synthetic\\extensions\\fixture.ts', '\\\\fixture-host\\share\\extensions\\fixture.ts']) {
    const parsed = parseExtensionsDrive('extensions', ['show', path])!
    assert.ok('action' in parsed)
    const action = parsed.action
    const catalog = {
      settings:'/synthetic/settings.json', packages:[], own:[{path,name:'fixture.ts',file:path,on:true,from:'folder'}], builtIn:[],
      updates:{checking:false,checkedAt:null},problems:[],readAt:'2025-01-01T00:00:00.000Z',error:null,
    }
    const returned = {screen:'extensions',revision:1,visible:true,focus:null,overlay:null,overlayStack:[],selection:null,extensionsDrive:{op:'show',status:'shown',catalog,selection:{path},persisted:false,takesEffect:'next-engine-reload'}}
    assert.equal(isExtensionsDriveAction(action), true)
    assert.equal(isExtensionsDriveView(returned), true)
    assert.equal(matchesExtensionsDrive(action, returned), true)
    assert.equal(matchesExtensionsDrive({...action,path:'/synthetic/foreign/fixture.ts'}, returned), false)
  }
  for (const path of ['relative/fixture.ts', 'C:fixture.ts', 'https://fixture.invalid/extension', '//fixture.invalid/extension', 'C://fixture.invalid/extension', '\\\\?\\C:\\device\\fixture.ts', '\\\\.\\pipe\\fixture']) {
    assert.throws(() => parseExtensionsDrive('extensions', ['show', path]))
  }
  assert.throws(() => parseExtensionsDrive('extensions', ['show', `/${'x'.repeat(4096)}`]))
  assert.throws(() => parseExtensionsDrive('extensions', ['show', '/synthetic/extension\u0000fixture']))
  assert.deepEqual(parseExtensionsDrive('extensions', ['show', 'builtin:core-extension']), {action:{kind:'extensions-drive',op:'show',path:'builtin:core-extension'},json:false})
  assert.throws(() => parseExtensionsDrive('extensions', ['show', 'builtin:bad/path']))
})
