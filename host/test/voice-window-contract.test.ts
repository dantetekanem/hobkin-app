import { expect, test } from 'bun:test'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
import { isVoiceWindowView, matchesVoiceWindow, matchesVoiceFocusView, parseVoiceWindow } from 'hobkin/src/cli/voice-window-contract.mjs'

const base = {screen:'home',revision:4,visible:true,focus:null,overlay:'voice',selection:null}
const idle = {op:'open',status:'applied',phase:'idle',preset:'tars',settings:false,controls:['start','end','settings'],activity:[]}

test('voice window grammar rejects unreviewed controls, targets and payloads',()=>{
  expect(parseVoiceWindow('open',['voice','--json'])).toEqual({action:{kind:'voice-window',op:'open'},json:true})
  expect(parseVoiceWindow('voice',['companion','jarvis'])).toEqual({action:{kind:'voice-window',op:'companion',preset:'jarvis'},json:false})
  for(const action of [
    {kind:'voice-window',op:'send',text:'not allowed'},
    {kind:'voice-window',op:'open',owner:'another'},
    {kind:'voice-window',op:'resume',token:'fake'},
    {kind:'voice-window',op:'companion',preset:'unknown'},
    {kind:'voice-settings-get'},
    {kind:'voice-settings-focus',field:'api-key',key:'fake'},
  ]) expect(isUiDriveAction(action)).toBe(false)
  for(const args of [['status','extra'],['start','--json','--json'],['companion','unknown'],['pause','--to','main']]) {
    expect(()=>parseVoiceWindow('voice',args)).toThrow('Invalid Voice Mode command')
  }
})

test('voice receipts are phase-bound, exact and non-content-bearing',()=>{
  const view = {...base,voice:idle}
  expect(isUiDriveView(view)).toBe(true)
  expect(matchesVoiceWindow({kind:'voice-window',op:'open'},view)).toBe(true)
  expect(matchesVoiceWindow({kind:'voice-window',op:'start'},view)).toBe(false)
  const handoff = {...base,voice:{...idle,op:'start',status:'human-handoff'}}
  expect(matchesVoiceWindow({kind:'voice-window',op:'start'},handoff)).toBe(true)
  const preset = {...base,voice:{...idle,op:'companion',status:'human-handoff',targetPreset:'jarvis',settings:true,controls:['companion']}}
  expect(matchesVoiceWindow({kind:'voice-window',op:'companion',preset:'jarvis'},preset)).toBe(true)
  expect(matchesVoiceWindow({kind:'voice-window',op:'companion',preset:'tars'},preset)).toBe(false)
  for(const invalid of [
    {...view,voice:{...idle,transcript:'private'}},
    {...view,voice:{...idle,activity:['private']}},
    {...view,voice:{...idle,activity:Array(11).fill('done')}},
    {...view,voice:{...idle,controls:['resume']}},
    {...view,voice:{...idle,controls:['start','start']}},
    {...view,overlay:null},
    {...view,screen:'private-label'},
    {...view,chat:{text:'private'}},
  ]) expect(isVoiceWindowView(invalid)).toBe(false)
  const focus={...base,screen:'settings',overlay:null,voiceSettingsFocus:{kind:'voice-settings-focus',field:'op-ref',status:'handoff'}}
  expect(isUiDriveView(focus)).toBe(true)
  expect(matchesVoiceFocusView({kind:'voice-settings-focus',field:'op-ref'},focus)).toBe(true)
  expect(matchesVoiceFocusView({kind:'voice-settings-focus',field:'api-key'},focus)).toBe(false)
  expect(isUiDriveView({...focus,voiceSettingsFocus:{...focus.voiceSettingsFocus,value:'fake'}})).toBe(false)
})
