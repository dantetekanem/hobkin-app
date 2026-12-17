import { readBackgroundBlur } from '#shared/protocol/ui-settings.ts'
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

/** Only the backgrounds and cards take opacity, never the text or focus ring. Blur follows separately on translucent windows. */
export function watchBackgroundOpacity(root: HTMLElement = document.documentElement) {
  const applyOpacity=(opacity:number)=>root.style.setProperty('--hb-opacity',String(stepOpacity(opacity,0)))
  const applyBlur=(blur:number)=>{ root.dataset.backdropBlur = String(readBackgroundBlur(blur)) }
  const current = useSettings.getState()
  applyOpacity(current.backgroundOpacity)
  applyBlur(current.backgroundBlur)
  return useSettings.subscribe((state,before)=>{
    if(state.backgroundOpacity!==before.backgroundOpacity) applyOpacity(state.backgroundOpacity)
    if(state.backgroundBlur!==before.backgroundBlur) applyBlur(state.backgroundBlur)
  })
}
