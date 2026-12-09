import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSkillsDriveView, matchesSkillsDrive, parseSkillsDrive } from '../../packages/hobkin/src/cli/skills-drive-contract.mjs'

const version = 'a'.repeat(64)
const row = (path: string) => ({path,file:path,name:'fixture',description:'synthetic fixture',on:true,from:'folder',package:null,shadowedBy:null,commandOnly:false,problem:null,version})
const view = (path: string) => ({screen:'skills',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],skillsDrive:{op:'show',query:null,selected:path,entries:[row(path)],more:false,file:{path,name:'fixture',description:'synthetic fixture',body:'opaque fixture',cut:false},status:'observed',reloadRequired:false,persisted:false,settings:'/synthetic/settings.json',readAt:'2025-01-01T00:00:00.000Z',problems:[]}})

test('skills CLI accepts qualified resource identifiers and validates synthetic returned selections', () => {
  for (const path of ['/synthetic/skills/fixture', 'C:\\synthetic\\skills\\fixture', '\\\\fixture-host\\share\\skills\\fixture']) {
    const parsed = parseSkillsDrive('skills', ['show', path, '--json'])!
    assert.deepEqual(parsed, {action:{kind:'skills-drive',op:'show',path},json:true})
    const returned = view(path)
    assert.equal(isSkillsDriveView(returned), true)
    assert.equal(matchesSkillsDrive(parsed.action, returned), true)
    assert.equal(matchesSkillsDrive({...parsed.action,path:'/synthetic/foreign/fixture'}, returned), false)
  }
})

test('skills CLI rejects relative, drive-relative, URL, and device namespace identifiers', () => {
  for (const path of ['relative/fixture', 'C:fixture', 'https://fixture.invalid/skill', '//fixture.invalid/skill', 'C://fixture.invalid/skill', '\\\\?\\C:\\device\\fixture', '\\\\.\\pipe\\fixture']) {
    assert.throws(() => parseSkillsDrive('skills', ['show', path]))
  }
  assert.throws(() => parseSkillsDrive('skills', ['show', `/${'x'.repeat(3000)}`]))
  assert.throws(() => parseSkillsDrive('skills', ['show', '/synthetic/skill\u0000fixture']))
})
