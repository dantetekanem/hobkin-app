import { lessons, isLesson } from '@/features/discovery/lessons.ts'
import type { HomeGuide } from '#shared/protocol/ui-drive-home.ts'
import type { UiDriveObservation } from '@/app/ui-drive.ts'
import { useTour } from '@/features/tour/store.ts'

/** The exact native tour layer or currently offered Tip, never a hidden setup or search result. */
export function observedHomeGuide(page:Document,surface:HomeGuide['surface'],before:UiDriveObservation,drawn:(node:HTMLElement)=>boolean,reachable:(node:HTMLElement)=>boolean): {owner:object;controls:Map<string,HTMLButtonElement>;value:HomeGuide}|undefined {
  const blank:HomeGuide={surface,status:'unavailable',id:null,title:null,at:null,stops:null,actions:[]}
  const controls=new Map<string,HTMLButtonElement>()
  const add=(scope:ParentNode,allowed:string[])=>{
    for(const button of scope.querySelectorAll<HTMLButtonElement>('button[data-ui-home-guide]')){
      const key=button.dataset.uiHomeGuide ?? ''
      if(allowed.includes(key)&&drawn(button)&&reachable(button)&&!button.disabled)controls.set(key,button)
    }
    return [...controls.keys()]
  }
  if(surface==='tour'&&before.overlay==='tour'&&before.overlayStack?.length===1&&before.overlayStack[0]==='tour'){
    const roots=[...page.querySelectorAll<HTMLElement>('[data-ui-home-tour]')].filter(node=>drawn(node))
    if(roots.length!==1) return
    const root=roots[0]!,s=useTour.getState()
    if(!s.open||s.steps[s.flow.at]?.id!==root.dataset.uiHomeTour||String(s.flow.at)!==root.dataset.uiHomeTourAt||String(s.steps.length)!==root.dataset.uiHomeTourStops)return
    return {owner:root,controls,value:{...blank,status:'available',id:root.dataset.uiHomeTour!,title:root.dataset.uiHomeTourTitle ?? s.steps[s.flow.at]!.title,at:s.flow.at,stops:s.steps.length,actions:add(root,['next','back','skip','done'])}}
  }
  if(before.overlay||before.overlayStack?.length||!before.owner||!(before.owner instanceof Element)||before.screen==='connect')return
  if(surface==='tour')return {owner:before.owner,controls,value:{...blank,actions:before.screen==='settings'?add(before.owner,['open']):[]}}
  const roots=[...page.querySelectorAll<HTMLElement>('[data-ui-home-tip]')].filter(node=>drawn(node))
  if(roots.length>1)return
  const root=roots[0],id=root?.dataset.uiHomeTip
  return root&&isLesson(id)?{owner:root,controls,value:{...blank,status:'available',id,title:lessons[id].title,actions:add(root,['close'])}}:{owner:before.owner,controls,value:blank}
}
