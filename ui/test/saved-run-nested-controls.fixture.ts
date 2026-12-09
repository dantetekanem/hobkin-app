import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { mock } from 'bun:test'
import { mountView } from './view-draws.ts'
import { savedCodemode } from '../src/features/agent-activity/codemode.ts'

// The color worker is unrelated; this fixture mounts the real saved entry and native unfolding handlers.
mock.module('@/features/review/code/use-highlighted.ts',()=>({useHighlighted:()=>({lines:[],styles:[],done:true})}))
test('saved codemode aggregate pages and raw folds use native handlers', async () => {
  const { SavedEntryStep } = await import('../src/features/reports/SavedRun.tsx')
  const source={id:'s',type:'message',message:{role:'assistant',content:[{type:'toolCall',name:'codemode',id:'c',arguments:{code:Array.from({length:500},()=> 'synthetic source').join('\n')}}]}}
  const result={id:'r',type:'message',message:{role:'toolResult',toolName:'codemode',toolCallId:'c',content:Array.from({length:500},()=> 'synthetic result').join('\n')}}
  const mounted=await mountView(()=>createElement(SavedEntryStep,{entry:source,codemode:savedCodemode([source,result]),index:0}))
  try {
    // Minimal event surface for the view's unfold notification; it doesn't change component state.
    Object.getPrototypeOf(mounted.container).dispatchEvent=()=>true
    type Node=typeof mounted.container
    const descend=(node:Node):Node[]=>[node,...node.childNodes.flatMap(descend)]
    const control=(kind:string)=>descend(mounted.container).find(n=>n.attributes['data-saved-control']===kind)
    const box=(kind:string)=>descend(mounted.container).find(n=>n.attributes['data-saved-control-box']===kind)
    assert.equal(String(control('codemode')?.attributes['aria-expanded']),'false')
    assert.equal(control('codemode-source-more'),undefined)
    assert.equal(box('codemode-source'),undefined)
    await mounted.change(()=>control('codemode-output-more')!.click())
    assert.equal(String(box('codemode-output')?.attributes['data-saved-presses']),'1')
    await mounted.change(()=>control('codemode-output-more')!.click())
    assert.equal(String(box('codemode-output')?.attributes['data-saved-presses']),'2')
    await mounted.change(()=>control('codemode-output-less')!.click())
    assert.equal(String(box('codemode-output')?.attributes['data-saved-presses']),'0')
    await mounted.change(()=>control('codemode')!.click())
    assert.equal(String(control('codemode')?.attributes['aria-expanded']),'true')
    assert.ok(box('codemode-source'))
    assert.ok(box('codemode-fields'))
    await mounted.change(()=>control('codemode')!.click())
    assert.equal(String(control('codemode')?.attributes['aria-expanded']),'false')
    assert.equal(box('codemode-fields'),undefined)
  } finally { await mounted.unmount() }
})
