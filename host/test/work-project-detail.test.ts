import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workProjectDetailHttp } from '../src/work-project-detail-http.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'

/** No server, project files, git or worker calls: disposable published facts only. */
test('project display is exact, distinguishes not-taken, and preserves disabled Work',()=>{
  const project=(slug:string,state:string)=>({slug,state,name:slug,priority:'P2',level:'casual',paused:false,prMode:'off'})
  const snapshot={work:{enabled:false,agents:0,projects:[project('one','chosen'),project('two','chosen'),project('three','chosen'),project('new','proposed')]},runs:[]}
  const seat={home:'/fixture',dataRoot:'/fixture/data',epoch:'epoch',app:{snapshot}}
  const serve=workProjectDetailHttp('local-fixture-token',()=>seat)
  const read=(project:string)=>{
    let status=0,body:any
    const req={url:`/work/project/show?project=${project}`,method:'GET',socket:{localPort:1234,remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:1234','x-hobkin-home':'%2Ffixture',authorization:'Bearer local-fixture-token'}} as unknown as IncomingMessage
    const res={writeHead:(code:number)=>{status=code;return{end:(text:string)=>{body=JSON.parse(text)}}}} as unknown as ServerResponse
    assert(serve(req,res));return {status,body}
  }
  const before=JSON.stringify(snapshot)
  assert.equal(read('one').body.project.state,'chosen')
  assert.equal(read('one').body.enabled,false)
  assert.equal(read('new').body.project.state,'proposed')
  assert.equal(read('new').body.sections,null)
  assert.equal(read('each').status,404)
  assert.equal(JSON.stringify(snapshot),before)
})

test('public project show validates exact authenticated read receipt without a service',async()=>{
  const {mkdtempSync,mkdirSync,writeFileSync,realpathSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os'),{join}=await import('node:path')
  const {parseWorkProjectDetail,runWorkProjectDetail}=await import('../../packages/hobkin/src/cli/work/project-detail.mjs')
  const home=realpathSync(mkdtempSync(join(tmpdir(),'project-detail-')))
  try {
    mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:1234,token:'detail-fixture-token'}))
    const snapshot={work:{enabled:false,projects:[{slug:'one',state:'chosen',priority:'P2'}]},runs:[]}
    const seat={home,dataRoot:home,epoch:'test-owner',app:{snapshot}}
    const serve=workProjectDetailHttp('detail-fixture-token',()=>seat)
    let forge=false
    const fetch=async (url:string,opts:RequestInit)=>{
      const address=new URL(url),headers=Object.fromEntries(new Headers(opts.headers).entries())
      const req={url:address.pathname+address.search,method:opts.method,socket:{localPort:1234,remoteAddress:'127.0.0.1'},headers:{...headers,host:address.host}} as unknown as IncomingMessage
      let status=0,body=''
      const res={writeHead:(code:number)=>{status=code;return{end:(text:string)=>{body=text}}}} as unknown as ServerResponse
      assert(serve(req,res));if(forge){const receipt=JSON.parse(body);receipt.project.slug='two';body=JSON.stringify(receipt)}
      return new Response(body,{status})
    }
    const parsed=parseWorkProjectDetail(['project','show','one'])!
    const receipt=await runWorkProjectDetail(home,parsed,{fetch})
    assert.equal(receipt.project.slug,'one');assert.equal(receipt.enabled,false)
    forge=true;await assert.rejects(runWorkProjectDetail(home,parsed,{fetch}))
  } finally {rmSync(home,{recursive:true,force:true})}
})
