// bun review-simulations/run.ts 01 [--facts]  •  local only, nothing submitted.
import assert from 'node:assert/strict'
import { runCase, type Probe, type Receipt } from './case.ts'
import dagre from '@dagrejs/dagre'

const topics = ['tests', 'ci', 'formal', 'design', 'release', 'escape', 'perf', 'scope'] as const
export type Review = {
  title: string; problem: string; plan: {check: string; judge: string}[]; scale: string; measure: string
  verdict: string; reason: string; comment: string
  nodes: {id: string; label: string; receipt: number}[]
  edges: [from: string, to: string, relation: string][]
  story: {focus: string; title: string; body: string; judgment: string}[]
  defense: [question: string, answer: string][]
  checks: Record<typeof topics[number], string>
}
export type Analysis = Awaited<ReturnType<typeof runCase>>
export type Take = {probe: Probe; review: (analysis: Analysis) => Review}

/** A card can only cite a real observation from its own execution. */
export function checkReview(review: Review, receipts: Receipt[]) {
  const nonempty = (s: string) => assert.ok(typeof s === 'string' && s.trim(), 'Missing text')
  for (const k of ['title','problem','scale','measure','verdict','reason','comment'] as const) nonempty(review[k])
  for (const topic of topics) nonempty(review.checks[topic])
  assert.equal(review.plan.length, 3)
  for (const stage of review.plan) { nonempty(stage.check); nonempty(stage.judge) }
  assert.equal(review.defense.length, 2)
  for (const pair of review.defense) { assert.equal(pair.length, 2); pair.forEach(nonempty) }
  const g = new dagre.graphlib.Graph({multigraph:true})
  g.setGraph({rankdir:'LR',ranksep:92,nodesep:52,edgesep:32,marginx:50,marginy:44,ranker:'network-simplex'})
  assert.ok(review.nodes.length >= 5 && review.nodes.length <= 8)
  const nodes = review.nodes.map(n => {
    assert.match(n.id, /^[A-Za-z][A-Za-z0-9_-]{0,35}$/)
    assert.ok(!g.hasNode(n.id), 'Duplicate node')
    nonempty(n.label)
    const row = receipts[n.receipt]
    assert.ok(row && Number.isInteger(n.receipt), 'Missing node evidence')
    g.setNode(n.id, {width:224, height:104})
    return {...n, kind:row.kind === 'runtime' ? 'Runtime' : 'Static', fact:row.fact, ref:row.ref}
  })
  const story = review.story.map(s => {
    const node = nodes.find(n => n.id === s.focus)
    assert.ok(node, `Unmapped step ${s.focus}`)
    nonempty(s.title); nonempty(s.body); nonempty(s.judgment)
    return {...s, evidence:node.fact, ref:node.ref}
  })
  assert.ok(story.length >= 4 && story.length <= 6)
  assert.equal(new Set(story.map(s => nodes.find(n => n.id === s.focus)?.kind)).size, 2, 'Tell both static and runtime evidence')
  review.edges.forEach(([v,w,label],i) => {
    nonempty(label); assert.ok(v!==w && g.hasNode(v) && g.hasNode(w), 'Dangling edge')
    g.setEdge(v,w,{},String(i))
  })
  assert.equal(dagre.graphlib.alg.components(g).length,1,'Disconnected graph')
  dagre.layout(g)
  const xy = nodes.map(n => {const {x,y}=g.node(n.id); return [Math.round(x-112),Math.round(y-52)]})
  const lines = review.edges.map(([v,w],i) => {
    const pts: { x: number; y: number }[] = g.edge(v,w,String(i)).points
    return pts.reduce((path,{x,y},j) => {
      const to = `${Math.round(x)},${Math.round(y)}`
      if (!j) return `M${to}`
      const prev=pts[j-1]!, mid=Math.round((prev.x+x)/2)
      return path+` C${mid},${Math.round(prev.y)} ${mid},${Math.round(y)} ${to}`
    },'')
  })
  return {...review,nodes,story,map:{w:Math.ceil(g.graph().width!),h:Math.ceil(g.graph().height!),xy,lines}}
}

export async function execute(id: string, factsOnly=false) {
  assert.match(id,/^(0[1-9]|10)$/)
  const take: Take = (await import(`./take-${id}.ts`)).default
  const analysis = await runCase(take.probe)
  if (factsOnly) return {id,...analysis}
  const review = checkReview(take.review(analysis),analysis.receipts)
  return {id,...analysis,...review}
}
if (import.meta.main) {
  const id = Bun.argv[2] ?? ''
  console.log(JSON.stringify(await execute(id, Bun.argv.includes('--facts'))))
}
