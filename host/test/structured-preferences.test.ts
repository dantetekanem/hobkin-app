import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UiSettingsFile } from '../src/ui-settings-file.ts'
import { DEFAULT_WORKING_VERBS, parseStructuredArgs, projectStructured } from 'hobkin/src/cli/structured-preferences.mjs'
import { SettingsSync } from '../../ui/src/features/settings/file-sync.ts'
import { main, parseArguments } from 'hobkin/src/cli/main.mjs'
import { initialize } from 'hobkin/src/cli/config.mjs'

function fixture(run: (file: UiSettingsFile, path: string) => void) {
  const root = mkdtempSync(join(tmpdir(),'structured-preferences-'))
  try { run(new UiSettingsFile(root),join(root,'ui-settings.json')) } finally { rmSync(root,{recursive:true,force:true}) }
}

test('structured command routing remains focus-only without explicit revision; reset-all distinct', () => {
  assert.equal(parseStructuredArgs('tool-color',['set','Bash','#AABBCC']),null)
  assert.equal(parseStructuredArgs('working-verbs',['reset']),null)
  assert.equal(parseStructuredArgs('working-verbs',['set','thinking','--if-version']),null)
  assert.deepEqual(parseArguments(['working-verbs','set','running','--home','--if-version','missing','--home','/fixture']).args,['set','running','--home','--if-version','missing'])
  assert.deepEqual(parseStructuredArgs('working-verbs',['show','--json']),{group:'workingVerbs',json:true})
  assert.throws(() => parseStructuredArgs('working-verbs',['reset','--if-version','missing']))
  assert.throws(() => parseStructuredArgs('tool-color',['set','Bash','url(foo)','--if-version','missing']))
  assert.deepEqual(parseStructuredArgs('working-verbs',['reset','running','--if-version','missing']),{change:{action:{kind:'working-verbs-reset-list',action:'running'},version:'missing'},json:false})
})

test('stale CAS is a byte-for-byte no-op; exact named set/reset preserve other members and unrelated fields', () => fixture((file,path) => {
  writeFileSync(path,JSON.stringify({toolColors:{Bash:'#111111',CUSTOM:'#333333',custom2:'#222222'},workingVerbs:{thinking:'ponder',running:'run',working:'work'},unknown:'keep'}))
  const original = readFileSync(path,'utf8'), version = file.read({}).version
  const change = {kind:'tool-color-set',tool:'bash',color:'#ABCDEF'}
  assert.deepEqual(file.changeStructured({version:'missing',action:change}),{status:'conflict'})
  assert.equal(readFileSync(path,'utf8'),original)
  const saved = file.changeStructured({version,action:change})
  assert.equal(saved.status,'saved')
  const observed = file.read({})
  assert.deepEqual(projectStructured(observed.values,'toolColors'),{status:'saved',values:{bash:'#abcdef',custom:'#333333',custom2:'#222222'}})
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')).unknown,'keep')
  assert.deepEqual(file.changeStructured({version,action:{kind:'working-verbs-reset-list',action:'running'}}),{status:'conflict'})
  assert.equal(file.changeStructured({version:observed.version,action:{kind:'working-verbs-reset-list',action:'running'}}).status,'saved')
  assert.equal(file.changeStructured({version:file.read({}).version,action:{kind:'tool-color-set',tool:'new_custom',color:'#123456'}}).status,'saved')
  assert.equal(file.changeStructured({version:file.read({}).version,action:{kind:'tool-color-reset',tool:'custom2'}}).status,'saved')
  assert.deepEqual(projectStructured(file.read({}).values,'toolColors').values,{bash:'#abcdef',custom:'#333333',new_custom:'#123456'})
  assert.deepEqual(file.read({}).values?.workingVerbs,{thinking:'ponder',running:DEFAULT_WORKING_VERBS.running,working:'work'})
  assert.equal(file.changeStructured({version:file.read({}).version,action:{kind:'tool-color-reset-all'}}).status,'saved')
  assert.deepEqual(file.read({}).values?.toolColors,{})
  assert.deepEqual(file.read({}).values?.workingVerbs,{thinking:'ponder',running:DEFAULT_WORKING_VERBS.running,working:'work'})
  assert.equal(file.changeStructured({version:file.read({}).version,action:{kind:'working-verbs-reset'}}).status,'saved')
  assert.deepEqual(file.read({}).values?.workingVerbs,DEFAULT_WORKING_VERBS)
  assert.equal(file.changeStructured({version:file.read({}).version,action:{kind:'working-verbs-set',action:'thinking',text:'Ponder\nMull'}}).status,'saved')
  assert.deepEqual(file.read({}).values?.workingVerbs,{...DEFAULT_WORKING_VERBS,thinking:'Ponder\nMull'})
  const unchanged = readFileSync(path,'utf8')
  assert.throws(() => file.changeStructured({version:file.read({}).version,action:{kind:'working-verbs-set',action:'other',text:'invalid'}}))
  assert.throws(() => file.changeStructured({version:file.read({}).version,action:{kind:'tool-color-set',tool:'bash',color:'#000000',extra:true}}))
  assert.equal(readFileSync(path,'utf8'),unchanged)
}))

test('public show is read-only, versioned, and projects only the requested validated preferences', async () => {
  const root = mkdtempSync(join(tmpdir(),'structured-show-'))
  try {
    initialize(root,{cwd:root})
    const file = new UiSettingsFile(root)
    const raw = JSON.stringify({toolColors:{Bash:'#AABBCC',bad:'not color'},workingVerbs:{thinking:'ponder',unknown:'ignored'},privateFuture:'private'})
    writeFileSync(file.path,raw)
    for (const [noun, group, values] of [['tool-color','toolColors',{bash:'#aabbcc'}],['working-verbs','workingVerbs',{...DEFAULT_WORKING_VERBS,thinking:'ponder'}]] as const) {
      let output = ''
      assert.equal(await main([noun,'show','--json','--home',root],{write(value:string){output+=value}}),0)
      assert.deepEqual(JSON.parse(output),{source:'saved window preferences',group,version:file.read({}).version,status:'saved',values,window:{status:'not observed'},effective:{status:'not observed'}})
    }
    for (const [noun,name,expected] of [['tool-color','BASH',{bash:'#aabbcc'}],['working-verbs','thinking',{thinking:'ponder'}],['tool-color','absent',{}]] as const) {
      let output = ''
      assert.equal(await main([noun,'show',name,'--json','--home',root],{write(value:string){output+=value}}),0)
      const parsed = JSON.parse(output)
      assert.equal(parsed.name,name.toLowerCase())
      assert.deepEqual(parsed.values,expected)
      assert.equal(parsed.version,file.read({}).version)
      assert.equal(parsed.status,name === 'absent' ? 'unset' : 'saved')
    }
    assert.equal(readFileSync(file.path,'utf8'),raw)
  } finally {rmSync(root,{recursive:true,force:true})}
})

test('native pending editor leaves win while an unrelated committed change is discovered', async () => {
  const root = mkdtempSync(join(tmpdir(),'structured-editor-'))
  try {
    const file = new UiSettingsFile(root)
    const initial = {toolColors:{bash:'#111111',custom:'#222222'},workingVerbs:{thinking:'think',running:'run',working:'work'}}
    file.save({version:'missing',values:initial})
    let local: Record<string, unknown> = initial
    const sync = new SettingsSync({local:()=>local,apply:values=>{local=values},read:async()=>file.read({}),save:async(version,values)=>file.save({version,values}),problem:message=>{throw Error(message)}},false)
    await sync.refresh()
    const version = file.read({}).version
    assert.equal(file.changeStructured({version,action:{kind:'tool-color-set',tool:'bash',color:'#abcdef'}}).status,'saved')
    local = {...local,workingVerbs:{...initial.workingVerbs,running:'new draft'}}
    assert.equal(sync.changed(),true)
    await sync.refresh()
    assert.deepEqual(file.read({}).values,{toolColors:{bash:'#abcdef',custom:'#222222'},workingVerbs:{thinking:'think',running:'new draft',working:'work'}})
    assert.deepEqual(local,file.read({}).values)
  } finally { rmSync(root,{recursive:true,force:true}) }
})
