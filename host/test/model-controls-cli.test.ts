import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { startHost } from '../src/host.ts'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { ClaudeCodeSettingsFile } from '../src/claude-code/settings.ts'
import { afterTest, Client, temporaryDirectory } from './support.ts'

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('model CLI reads the scripted host and guards future-tier inherit and explicit inert catalog update', {timeout:30000}, async t=>{
  const temp=temporaryDirectory(t),home=join(temp,'home')
  let confirms=0,approved=false
  const host=await startHost({root:home,keychain:false,integrationFolder:[],origins:[DEV_UI_ORIGIN],scripted:{reply:()=>({text:'fixture'})}},async()=>{confirms++;return approved})
  afterTest(t,()=>host.close())
  const client=await Client.connect(host);afterTest(t,()=>client.close());await client.live()
  const run=(...args:string[])=>new Promise<{code:number,out:string,err:string}>(resolve=>execFile(process.execPath,[cli,...args,'--home',home,'--json'],{cwd:temp,timeout:15000,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err})))
  const configFile=join(home,'config.json'), seeded=JSON.parse(readFileSync(configFile,'utf8'))
  seeded.tiers={...seeded.tiers,fast:{model:'openai/fixture',effort:'low'}}
  writeFileSync(configFile,JSON.stringify(seeded))
  const provider=new ClaudeCodeSettingsFile(home);provider.apply({tiers:{fast:{model:'haiku',effort:'low'}}})
  const before=readFileSync(configFile)
  const listing=await run('models','list');assert.equal(listing.code,0,listing.err)
  const observed=JSON.parse(listing.out);assert.equal(observed.kind,'models.list');assert.equal(confirms,0);assert.equal(Object.keys(observed.futureTiers).length,4);assert.match(observed.version,/^[a-f0-9]{64}$/)
  const setting=await run('tiers','follow','fast','--version',observed.version)
  assert.notEqual(setting.code,0,setting.out);assert.match(setting.err,/declined/);assert.equal(confirms,1)
  assert.deepEqual(readFileSync(configFile),before);assert.equal(provider.read().tiers.fast?.model,'haiku')
  approved=true
  const changed=await run('tiers','follow','fast','--version',observed.version)
  assert.equal(changed.code,0,changed.err)
  const receipt=JSON.parse(changed.out);assert.equal(receipt.status,'saved');assert.equal(receipt.futureTiers.fast.follows,'background')
  assert.equal(JSON.parse(readFileSync(configFile,'utf8')).tiers?.fast,undefined)
  assert.equal(provider.read().tiers.fast,undefined)
  assert.deepEqual(receipt.completed,['Pi tier binding','Claude Code override cleared'])
  const stale=await run('tiers','follow','fast','--version',observed.version)
  assert.equal(JSON.parse(stale.out).status,'stale')
  const refreshed=await run('models','update')
  assert.equal(refreshed.code,0,refreshed.err)
  const refreshedReceipt=JSON.parse(refreshed.out);assert.equal(refreshedReceipt.status,'updated');assert.match(refreshedReceipt.catalogSource,/scripted/);assert.deepEqual(refreshedReceipt.errors,[])
})
