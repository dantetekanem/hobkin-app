import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { runWindowPreferences } from '../src/cli/window-preferences.mjs';
import { parseUiDrive } from '../src/cli/ui-drive.mjs';
import { isUiDriveSettingsAction, matchesSettingsReceipt, projectSettingsWindowView } from '../src/cli/settings-window-client.mjs';

test('only the explicit reviewed sound preview grammar admits playback; open and ordinary reads are different actions', () => {
  const expected = {kind:'sound-preview'};
  assert.deepEqual(parseUiDrive('settings',['sound','preview']),{action:expected,json:false});
  assert.deepEqual(parseUiDrive('settings',['sound','preview','--json']),{action:expected,json:true});
  for (const words of [['sound'],['sound','status'],['sound','list'],['sound','preview','hop'],['sound','preview','--force'],['sound','preview','--json','--json']]) {
    assert.throws(() => parseUiDrive('settings',words));
  }
  assert.equal(isUiDriveSettingsAction({...expected,cue:'hop'}),false);
  assert.deepEqual(parseUiDrive('open',['settings','--section','sound']).action,{kind:'open-settings',section:'sound'});
  assert.deepEqual(parseUiDrive('ui',['state']).action,{kind:'state'});
  assert.deepEqual(parseUiDrive('ui',['read']).action,{kind:'read'});
  const receipt = {kind:'sound-preview',status:'applied',preview:{outcome:'awaiting-user',cue:'hop',reason:'audio-activation'}};
  const view = {screen:'settings-preference',revision:1,visible:true,focus:null,overlay:null,selection:null,settings:receipt};
  assert.deepEqual(projectSettingsWindowView(expected,view),view);
  assert.equal(matchesSettingsReceipt({kind:'read-setting',key:'sound'},receipt),false);
  assert.throws(() => projectSettingsWindowView(expected,{...view,settings:{...receipt,preview:{...receipt.preview,played:true}}}));
});

test('saved settings list and get are file-only observations, even when no window or audio exists', async t => {
  const dir = mkdtempSync(join(tmpdir(),'hobkin-sound-list-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const home = join(dir,'home');
  initialize(home,{cwd:dir});
  const list = JSON.parse(await runWindowPreferences(home,['list','--json']));
  assert.ok(list.settings.some(row => row.key === 'sound'));
  assert.ok(list.settings.some(row => row.key === 'soundStyle'));
  const sound = JSON.parse(await runWindowPreferences(home,['get','sound','--json']));
  assert.equal(sound.effective.status,'not observed');
  assert.equal(Object.hasOwn(sound,'preview'),false);
});
