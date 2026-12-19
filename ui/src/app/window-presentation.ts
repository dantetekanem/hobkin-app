import { useSettings } from '@/features/settings/store.ts'
import { stepOpacity } from '@/features/settings/rules.ts'

/** The actual page's CSS presentation, initialized on frame mount and updated on live hydration. */
export function watchPresentationAttributes(root: HTMLElement = document.documentElement) {
  const apply = ({movement,typeFace,fontSize}: ReturnType<typeof useSettings.getState>) => {
    root.dataset.motion = movement
    root.dataset.type = typeFace
    root.dataset.fontSize = fontSize
  }
  apply(useSettings.getState())
  return useSettings.subscribe((state,before)=>{
    if(state.movement!==before.movement || state.typeFace!==before.typeFace || state.fontSize!==before.fontSize) apply(state)
  })
}

/** Only the backgrounds and cards take opacity, never the text or focus ring. */
export function watchBackgroundOpacity(root: HTMLElement = document.documentElement) {
  const applyOpacity=(opacity:number)=>root.style.setProperty('--hb-opacity',String(stepOpacity(opacity,0)))
  applyOpacity(useSettings.getState().backgroundOpacity)
  return useSettings.subscribe((state,before)=>{
    if(state.backgroundOpacity!==before.backgroundOpacity) applyOpacity(state.backgroundOpacity)
  })
}
