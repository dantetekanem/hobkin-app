import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUiDriveSettingsAction, matchesSettingsReceipt, projectSettingsWindowView } from '../src/cli/settings-window-client.mjs';

const version = 'a'.repeat(64);
const read = {kind: 'read-setting', key: 'movement'};
const view = settings => ({screen:'settings-preference', revision: 1, visible:true, focus:null, overlay:null, selection:null, settings});

describe('closed live settings wire grammar', () => {
  it('only admits reviewed effective keys, hashes and section IDs', () => {
    for (const action of [read, {...read,key:'newHobkin'}, {...read,key:'lastCompute'}, {kind:'refresh-settings',key:'movement',version}, {kind:'open-settings',section:'sound'}, {kind:'open-settings'}, {kind:'close-settings'}, {kind:'sound-preview'}]) assert.equal(isUiDriveSettingsAction(action), true);
    for (const action of [
      {kind:'refresh-settings',key:'newHobkin',version}, {kind:'refresh-settings',key:'lastCompute',version}, {...read,key:'usageEvents'}, {...read,key:'feedback'}, {...read,key:'agents'}, {...read,key:'dailyTokens'}, {...read,key:'__proto__'}, {...read,value:'still'},
      {kind:'refresh-settings',key:'movement',version:'../file'}, {kind:'open-settings',section:'#sound'}, {kind:'open-settings',section:'toString'},
    ]) assert.equal(isUiDriveSettingsAction(action), false);
  });
  it('validates and projects only matching private evidence', () => {
    const receipt = {...read,status:'applied',value:'still'};
    assert.deepEqual(projectSettingsWindowView(read,view(receipt)),view(receipt));
    for (const settings of [{...receipt,value:'/private/path'}, {...receipt,key:'messageReveal'}, {...receipt,reason:'detail'}, {...receipt,status:'pending'}, {...receipt,value:null}, {...receipt,value:false}]) assert.throws(() => projectSettingsWindowView(read,view(settings)), /Invalid UI settings/);
    assert.throws(() => projectSettingsWindowView(read,{...view(receipt),controls:[]}), /Invalid UI settings/);
    assert.throws(() => projectSettingsWindowView({kind:'state'},view(receipt)), /Invalid UI settings/);
    assert.equal(matchesSettingsReceipt({kind:'refresh-settings',key:'movement',version},{kind:'refresh-settings',key:'movement',status:'applied',version:'b'.repeat(64)}),false);
    assert.equal(matchesSettingsReceipt({kind:'open-settings',section:'sound'},{kind:'open-settings',status:'applied',section:'privacy'}),false);
    assert.equal(matchesSettingsReceipt({kind:'read-setting',key:'reviewPanel.panelShare'},{kind:'read-setting',key:'reviewPanel.panelShare',status:'applied',value:null}),true);
    const close = {kind:'close-settings'};
    const returned={...view({...close,status:'applied',returnedTo:'reports'}),screen:'reports'};
    assert.deepEqual(projectSettingsWindowView(close,returned),returned);
    for(const fake of [{...returned,screen:'home'},{...returned,focus:'screen'},{...returned,settings:{...returned.settings,returnedTo:'private-screen'}},{...returned,settings:{...returned.settings,focus:'invented'}}]) assert.throws(()=>projectSettingsWindowView(close,fake),/Invalid UI settings/);
    assert.throws(()=>projectSettingsWindowView({kind:'state'},returned),/Invalid UI settings/);
    assert.equal(isUiDriveSettingsAction({...close,screen:'home'}),false);
    const launch = {...read,key:'lastCompute'};
    const hint = {form:'chat',engine:'tier',tier:'high',folder:'project',machine:'named',subagents:'local',workspace:'present',source:'project',admission:'not observed'};
    const launchReceipt = {...launch,status:'applied',value:hint};
    assert.deepEqual(projectSettingsWindowView(launch,view(launchReceipt)),view(launchReceipt));
    for (const value of [{...hint,admission:'allowed'}, {...hint,machine:'/private/path'}, {...hint,secret:'private'}, {...hint,tier:'private'}]) assert.throws(() => projectSettingsWindowView(launch,view({...launchReceipt,value})), /Invalid UI settings/);
  });
});
