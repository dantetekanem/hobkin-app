import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { metricsReader } from '../src/metrics.ts'
import { workMetricsHttp, projectStatistics } from '../src/work-metrics-http.ts'
import { dayOf } from 'hobkin/src/cli/work/metrics.mjs'

const entry=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
test('real CLI reads the native metrics fold, exact local buckets and distinct same-name project rows',async t=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-metrics-access-')))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'client'));mkdirSync(join(home,'work'))
  const now=new Date(2026,10,21,15).getTime(), day=dayOf(now), yesterday=dayOf(new Date(2026,10,20,12))
  const previous=new Date(2026,10,20,13).toISOString(), at=new Date(now).toISOString()
  const write=(path:string,records:object[])=>writeFileSync(path,records.map(r=>JSON.stringify(r)).join('\n')+'\n')
  write(join(home,'work','projects.jsonl'),['api','web'].map(slug=>({slug,name:'Twin',state:'chosen'})))
  for(const slug of ['api','web']){
    mkdirSync(join(home,'work',slug));write(join(home,'work',slug,'items.jsonl'),[
      {id:'same',key:'same',title:'Same',state:'doing',at:previous},
      {id:'same',state:'branch',updatedAt:previous},
      slug==='api'?{id:'same',landed:{at,route:'manual',sha:'abcdef012345'}}:{id:'same',state:'declined',updatedAt:previous},
    ])
  }
  const read=metricsReader({data:()=>home,root:home,now:()=>now})
  const native=await read(7)
  const projected=projectStatistics(native,{days:7,chart:'merged'})!
  assert.deepEqual(projected.denominator,{merged:1,decided:2,answered:0,byItself:0})
  assert.equal(projected.rates.byItselfShare,0);assert.equal(projected.rates.riskyShare,null)
  assert.equal(projected.drilldown?.state,'complete');assert.equal(projected.drilldown?.rows?.length,2)
  assert.equal(projectStatistics({...native,decided:undefined},{days:7,chart:'merged'})?.drilldown?.state,'unavailable')
  assert.equal(projectStatistics({...native,decided:[]},{days:7,chart:'merged'})?.drilldown?.state,'partial')
  const app={},token='fixture-metrics-access-secret';let epoch='fixture';let reads=0, replace=false
  const handler=workMetricsHttp(token,()=>({home,dataRoot:home,epoch,app}),async days=>{reads++;const metrics=await read(days);if(replace)epoch='changed';return metrics})
  const server=createServer((req,res)=>{if(!handler(req,res))res.writeHead(404).end()})
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())))
  writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as AddressInfo).port,token}))
  const run=(...args:string[])=>new Promise<{status:number|null;value:any}>((resolve,reject)=>{
    const child=spawn(process.execPath,[entry,'work','metrics',...args,'--home',home],{cwd:home,env:{...process.env,HOME:home,HOBKIN_HOME:home,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']})
    let out='',err='';child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>err+=c);child.on('error',reject);child.on('close',status=>{try{resolve({status,value:JSON.parse(out)})}catch{reject(Error(out+'\n'+err))}})
  })
  const success=async(...args:string[])=>{const r=await run(...args);assert.equal(r.status,0,JSON.stringify(r.value));return r.value.statistics}
  assert.deepEqual(await success('--days','7','--chart','merged'),projected)
  const selected=await success('--days','7','--project','web','--chart','merged','--from',yesterday,'--to',yesterday)
  assert.equal(selected.rates.firstPassRate,1);assert.equal(selected.rates.byItselfShare,null);assert.deepEqual(selected.drilldown.rows.map((r:any)=>r.slug),['web']);assert.equal(selected.spans,null)
  const zero=await success('--days','7','--project','web','--chart','merged','--from',day,'--to',day)
  assert.equal(zero.drilldown.expected,0);assert.deepEqual(zero.drilldown.rows,[]);assert.equal(zero.rates.firstPassRate,null)
  assert.equal((await success('--days','90')).buckets.length,90)
  assert.notEqual((await run('--days','30','--project','Twin')).status,0)
  const before=reads;assert.notEqual((await run('--days','14')).status,0);assert.equal(reads,before)
  replace=true;assert.notEqual((await run('--days','7')).status,0)
})
