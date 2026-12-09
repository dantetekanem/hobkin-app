import { afterEach, describe, expect, test } from 'bun:test'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { providerDefaultsHttp } from '../src/provider-defaults-http.ts'
import { ClaudeCodeSettingsFile } from '../src/claude-code/settings.ts'
import { AntigravitySettingsFile } from '../src/antigravity/settings.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('provider defaults native admission', () => {
  test('passive show, approved future kinds, decline, stale and unsupported', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'providers-'))); roots.push(home)
    const claude = new ClaudeCodeSettingsFile(home), agy = new AntigravitySettingsFile(home)
    agy.apply({enabled: true, tiers: {fast: {model: 'default', effort: 'low'}}})
    let native = 'approve', epoch = 'one', confirms = 0, haveCatalog = false
    const serve = providerDefaultsHttp('fixture-token', () => ({home, dataRoot: home, epoch}), provider => ({installed: true, signedIn: null, ...(provider==='antigravity'&&haveCatalog?{models:[{id:'fixture-model',efforts:['low','high']}]}:{})}), async prompt => {
      confirms++; expect(prompt).toContain('Future')
      if (native === 'change') { epoch = 'two'; return true }
      if (native === 'replace-config') { claude.apply({effort:'low'}); return true }
      if (prompt.includes('"permissions":"all"')) expect(prompt).toContain('Approve the exact permission and sandbox choices')
      return native === 'approve'
    })
    const server = createServer((req,res) => { if (!serve(req,res)) res.writeHead(404).end() })
    await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve))
    try {
      const port = (server.address() as {port:number}).port
      const ask = async (body: object) => {
        const response = await fetch(`http://127.0.0.1:${port}/providers/defaults`, {method:'POST', headers:{authorization:'Bearer fixture-token','content-type':'application/json','x-hobkin-home':encodeURIComponent(home),'x-hobkin-data-root':encodeURIComponent(home)},body:JSON.stringify(body)})
        return response.json() as Promise<any>
      }
      const show = async (provider = 'claude-code') => ask({op:'show', provider})
      const before = await show(); expect(before.main).toBe('pi'); expect(before.availability.signedIn).toBeNull(); expect(confirms).toBe(0)
      const configure = (revision:string, patch:object, provider = 'claude-code') => ask({op:'configure',provider,revision,patch})
      const changed = await configure(before.revision,{enabled:true,kinds:{work:false,routines:false},model:'sonnet',effort:'high'})
      expect(changed.ok).toBe(true)
      expect(changed.futureWithoutOverride).toEqual({work:'antigravity',sessions:'claude-code',routines:'antigravity'})
      expect((await configure(changed.revision,{model:'sonnet'})).outcome).toBe('unchanged'); expect(confirms).toBe(1)
      expect(claude.read().kinds.sessions).toBe(true); expect(agy.read().kinds.sessions).toBe(false); expect(agy.read().tiers.fast?.model).toBe('default')
      expect((await configure(before.revision,{permissions:'all'})).code).toBe('stale')
      native = 'decline'; const current = await show()
      expect((await configure(current.revision,{permissions:'all'})).code).toBe('declined'); expect(claude.read().permissions).toBe('auto')
      native = 'change'; expect((await configure(current.revision,{permissions:'all'})).code).toBe('stale'); expect(claude.read().permissions).toBe('auto')
      native='replace-config'; const sameOwner = await show()
      expect((await configure(sameOwner.revision,{permissions:'all'})).code).toBe('stale'); expect(claude.read().permissions).toBe('auto')
      native='approve'; const expanded = await show()
      expect((await configure(expanded.revision,{permissions:'all'})).outcome).toBe('saved'); expect(claude.read().permissions).toBe('all')
      expect((await configure((await show()).revision,{sandbox:true})).code).toBe('invalid')
      const currentAgy = await show('antigravity')
      expect((await configure(currentAgy.revision,{model:'unsupported',effort:'max'},'antigravity')).code).toBe('unsupported'); expect(agy.read().model).toBe('default')
      expect((await configure(currentAgy.revision,{tiers:{}},'antigravity')).code).toBe('invalid')
      // Drive the packaged entry point against the same inert owner with a disposable home.
      writeFileSync(join(home,'client','host.json'),JSON.stringify({port,token:'fixture-token'}))
      const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
      const run = (...args:string[]) => new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
        const child=spawn(process.execPath,[entry,'providers',...args,'--home',home],{cwd:home, env:{...process.env,HOME:home,HOBKIN_HOME:home,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']})
        let stdout='',stderr='';child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
      })
      const observed=await run('show','antigravity','--json'); expect(observed.status).toBe(0)
      const observedRevision=JSON.parse(observed.stdout).revision
      native='approve'
      const approved=await run('configure','antigravity','--if-version',observedRevision,'--sandbox','true','--model','default','--permissions','ask','--json')
      expect(approved.status).toBe(0); expect(JSON.parse(approved.stdout).outcome).toBe('saved'); expect(agy.read().sandbox).toBe(true)
      expect((await run('configure','antigravity','--if-version',observedRevision,'--sandbox','false')).status).not.toBe(0)
      expect(agy.read().sandbox).toBe(true)
      haveCatalog=true; const catalog=await show('antigravity')
      expect((await configure(catalog.revision,{model:'fixture-model',effort:'max'},'antigravity')).code).toBe('unsupported')
      expect((await configure(catalog.revision,{model:'fixture-model',effort:'high'},'antigravity')).outcome).toBe('saved'); expect(agy.read().model).toBe('fixture-model')
    } finally { server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve())) }
  })
})
