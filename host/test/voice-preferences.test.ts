import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VoiceSettingsFile } from '../src/voice/settings.ts'
import { voiceSettings } from '../src/voice/preferences.ts'
import { parseVoiceSettings, voiceSettingsAction, matchesVoiceSettingsFocus } from 'hobkin/src/cli/voice-settings-contract.mjs'

test('persisted settings are redacted, compare-and-set and preserve unrelated credentials',()=>{
  const dir=mkdtempSync(join(tmpdir(),'voice-choice-fixture-'))
  try {
    const file=new VoiceSettingsFile(dir)
    const fixture={apiKey:'fixture-this-is-not-a-key',opRef:'fixture-this-is-not-a-ref',personality:'private fixture text',opaque:{keep:true},enabled:false,voice:'tars',thinking:'medium'}
    writeFileSync(file.path,JSON.stringify(fixture),{mode:0o600})
    const read=voiceSettings(file,{kind:'voice-settings-get'})
    assert.equal(read.status,'ok'); if(read.status!=='ok')return
    assert.equal(read.settings.personality,'custom')
    assert.doesNotMatch(JSON.stringify(read),/fixture|private/)
    const choice=read.settings.version
    assert.deepEqual(voiceSettings(file,{kind:'voice-settings-set',field:'enabled',value:'on',version:choice}),{status:'handoff',field:'enabled'})
    assert.deepEqual(JSON.parse(readFileSync(file.path,'utf8')),fixture)
    const saved=voiceSettings(file,{kind:'voice-settings-set',field:'thinking',value:'high',version:choice})
    assert.equal(saved.status,'saved')
    assert.deepEqual(JSON.parse(readFileSync(file.path,'utf8')),{...fixture,thinking:'high'})
    assert.deepEqual(voiceSettings(file,{kind:'voice-settings-set',field:'persona',value:'alfred',version:choice}),{status:'conflict'})
    if(saved.status!=='saved')return
    const started=voiceSettings(file,{kind:'voice-settings-set',field:'starter',value:'butler',version:saved.settings.version})
    assert.equal(started.status,'saved');if(started.status!=='saved')return
    assert.equal(started.settings.personality,'butler')
    const cleared=voiceSettings(file,{kind:'voice-settings-set',field:'personality',value:'clear',version:started.settings.version})
    assert.equal(cleared.status,'saved')
    const {personality,...unrelated}=fixture
    assert.deepEqual(JSON.parse(readFileSync(file.path,'utf8')),{...unrelated,thinking:'high'})
    chmodSync(file.path,0o644)
    assert.deepEqual(voiceSettings(file,{kind:'voice-settings-get'}),{status:'unavailable'})
  } finally {rmSync(dir,{recursive:true,force:true})}
})
test('closed setting grammar rejects free text and receipt mismatches without echoing',()=>{
  assert.deepEqual(parseVoiceSettings(['focus','api-key','--json']),{action:{kind:'voice-settings-focus',field:'api-key'},json:true})
  assert.throws(()=>parseVoiceSettings(['set','personality','not allowed','--version','c'.repeat(64)]),e=>e instanceof Error&&!e.message.includes('not allowed'))
  assert.equal(voiceSettingsAction({kind:'voice-settings-focus',field:'op-ref',value:'fixture secret'}),false)
  assert.equal(matchesVoiceSettingsFocus({kind:'voice-settings-focus',field:'api-key'},{kind:'voice-settings-focus',field:'op-ref',status:'handoff'}),false)
})
