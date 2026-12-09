import { isThemesAction, isThemesReceipt, type ThemesAction, type ThemesList, type ThemesReceipt } from 'hobkin/src/cli/themes-settings-contract.mjs'
import { KEPT_THEMES_MAX, STALE_THEME_SNAPSHOT, themeSnapshotText } from '#shared/protocol/theme-history.ts'
import { baseTheme } from '../../app/base-theme.ts'
import { hostStore, runCommand } from '../../lib/host/client.ts'
import { themeCardRevision, themeSwatches, themeToRestore } from './kept-themes.ts'
import { applyLiveSettings } from './live-window.ts'
import { mountedSettingsTarget } from './section-navigation.ts'
import { useSettings } from './store.ts'

const requests = new Map<HTMLInputElement,(text:string)=>boolean>()
/** Only the existing request field receives the draft, never the chat composer or Send. */
export function registerThemeRequest(node: HTMLInputElement, receive:(text:string)=>boolean):()=>void {
  requests.set(node,receive)
  return () => { if (requests.get(node)===receive) requests.delete(node) }
}

function drawn(node: HTMLElement):boolean {
  if (!node.isConnected || !node.getClientRects().length || node.closest('[hidden],[inert],[aria-hidden="true"],[data-base-ui-inert]')) return false
  for (let at: HTMLElement|null=node; at; at=at.parentElement) {
    const style=at.ownerDocument.defaultView?.getComputedStyle(at)
    if (style?.display==='none'||style?.visibility==='hidden'||Number(style?.opacity)===0) return false
  }
  return true
}
function card(section: HTMLElement, id:string):HTMLElement|undefined {
  const swatch=themeSwatches(hostStore.getState().themes,useSettings.getState().customTheme).find(s=>s.id===id)
  if(!swatch) return
  const matches=[...section.querySelectorAll<HTMLElement>('[data-kept-theme]')].filter(node=>node.dataset.keptTheme===id && drawn(node))
  return matches.length===1 && matches[0]!.dataset.keptThemeRevision===themeCardRevision(swatch) ? matches[0] : undefined
}
function baseControl(section:HTMLElement, value:string):HTMLElement|undefined {
  const matches=[...section.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Theme"] > button[role="radio"][data-value]')].filter(node=>node.dataset.value===value&&drawn(node))
  return matches.length===1?matches[0]:undefined
}
async function hash(text: string):Promise<string> {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('')
}
const digest=(data:unknown)=>hash(JSON.stringify(data))
function snapshot() {
  const host=hostStore.getState(), settings=useSettings.getState(), base=baseTheme.getState()
  return {host, settings, base, current:settings.customTheme?'custom' as const:base}
}
type Snapshot=ReturnType<typeof snapshot>
function unchanged(before:Snapshot, after:Snapshot) {
  return before.host.themes===after.host.themes && before.host.appearance===after.host.appearance && before.settings.appearanceId===after.settings.appearanceId && before.settings.customTheme===after.settings.customTheme && before.base===after.base
}
/** Versions bind the target to the whole observed history and current choice; replacing even the current theme invalidates a prior apply. */
async function readThemeChoices(before:Snapshot, visible:(id:string)=>boolean):Promise<{list:ThemesList;expected:string}> {
  const {host, current}=before
  const expected=await hash(themeSnapshotText(host.themes!,host.appearance))
  const version=await digest([expected,host.home,host.epoch,before.base,current])
  const swatches=themeSwatches(host.themes,current==='custom')
  const restore=themeToRestore(host.themes)?.id
  return {expected,list:{current,version,restore:swatches.some(s=>s.id===restore)?restore!:null,limit:KEPT_THEMES_MAX,choices:await Promise.all(swatches.map(async s=>({id:s.id,title:s.title,version:await digest([version,s.id]),on:s.on,visible:current==='custom'&&visible(s.id)})))}}
}

export async function applyThemesSettings(action:ThemesAction,signal:AbortSignal,run=runCommand):Promise<ThemesReceipt> {
  const reply=(status:'pending'|'stale'|'unavailable'):ThemesReceipt=>({...action,status})
  if (!isThemesAction(action)||signal.aborted) return reply('unavailable')
  const start=hostStore.getState()
  const opened=await applyLiveSettings({kind:'open-settings',section:'appearance'},signal)
  if (opened.status!=='applied') return reply(opened.status==='pending'?'pending':'unavailable')
  const section=mountedSettingsTarget(document,'appearance')
  const owned=()=>!signal.aborted&&!document.hidden&&document.hasFocus()&&hostStore.getState().link==='open'&&hostStore.getState().epoch===start.epoch&&hostStore.getState().home===start.home&&!!section&&drawn(section)&&mountedSettingsTarget(document,'appearance')===section
  const current=()=>owned()&&document.activeElement===section
  if(!current()) return reply('unavailable')
  if(action.kind==='themes-request') {
    if(!useSettings.getState().customTheme) return reply('unavailable')
    const matches=[...requests].filter(([node])=>section!.contains(node)&&drawn(node))
    if(matches.length!==1) return reply('unavailable')
    const [node,receive]=matches[0]!
    if(node.value || !receive(action.text)) return reply('pending')
    node.focus()
    return owned()&&document.activeElement===node?{...action,status:'pending',result:{handoff:true}}:reply('pending')
  }
  const before=snapshot()
  if(!before.host.themes) return reply('unavailable') // no live history evidence
  if(before.host.appearance&&before.host.appearance.id!==before.settings.appearanceId) return reply('pending')
  if(before.host.themes.showing&&before.current!=='custom') return reply('pending')
  const {list,expected}=await readThemeChoices(before,id=>!!card(section!,id))
  if(!current()) return reply('unavailable')
  if(!unchanged(before,snapshot())) return reply('stale')
  if(action.kind==='themes-list') {
    const receipt={...action,status:'applied' as const,result:list}
    return isThemesReceipt(receipt)?receipt:reply('unavailable')
  }
  const choice='id' in action?list.choices.find(c=>c.id===action.id):undefined
  if(action.kind==='themes-restore') {
    if(list.version!==action.version || list.restore!==action.id) return reply('stale')
    if(!baseControl(section!,'custom')) return reply('unavailable')
  } else if('id' in action) {
    if(choice?.version!==action.version) return reply('stale')
    if(!choice.visible || !card(section!,action.id)) return reply('unavailable')
  } else {
    if(action.version!==list.version) return reply('stale')
    if(!baseControl(section!,action.base)) return reply('unavailable')
  }
  if(action.kind==='themes-preview') {
    // The native miniature is the preview. Focusing it does not click the radio or pick the kept theme.
    const node=card(section!,action.id)!
    node.scrollIntoView({block:'nearest',inline:'nearest'})
    node.focus({preventScroll:true})
    return owned()&&document.activeElement===node?{...action,status:'pending',result:{handoff:true}}:reply('pending')
  }
  if(action.kind==='themes-remove'&&choice?.on) return reply('unavailable')
  const restore=list.restore
  if(action.kind==='themes-restore'&&!restore) return reply('unavailable')
  // The same host transactions used by native Settings: the host saves and then broadcasts its state.
  try {
    switch(action.kind) {
      case 'themes-base': await run('appearance.use',{theme:action.base,expected}); break
      case 'themes-restore': await run('appearance.pick',{id:restore!,expected}); break
      case 'themes-use': await run('appearance.pick',{id:action.id,expected}); break
      case 'themes-rename': await run('appearance.rename',{id:action.id,name:action.name,expected}); break
      case 'themes-remove': await run('appearance.remove',{id:action.id,expected}); break
    }
  } catch (error) { return reply(error instanceof Error && error.message===STALE_THEME_SNAPSHOT?'stale':'unavailable') }
  if(!current()) return reply('unavailable')
  const after=snapshot(), kept=after.host.themes
  // A host acknowledgement alone is not proof of the window's visible application.
  if(action.kind==='themes-base'&&after.current===action.base&&after.host.appearance?.use===action.base&&after.host.appearance.id===after.settings.appearanceId&&kept&&!kept.showing) return {...action,status:'applied',result:{current:action.base}}
  if(action.kind==='themes-use'||action.kind==='themes-restore') {
    const id=action.kind==='themes-use'?action.id:restore!
    const expected=before.host.themes.themes.find(t=>t.id===id), saved=kept?.themes.find(t=>t.id===id)
    if(expected&&saved&&JSON.stringify(expected)===JSON.stringify(saved)&&after.current==='custom'&&kept?.showing&&kept.worn===id&&after.host.appearance?.id===after.settings.appearanceId) return {...action,status:'applied',result:{current:'custom',id}}
  }
  if(action.kind==='themes-rename'&&kept?.themes.some(t=>t.id===action.id&&t.name===action.name)) return {...action,status:'applied',result:{id:action.id,name:action.name}}
  if(action.kind==='themes-remove'&&kept&&!kept.themes.some(t=>t.id===action.id)) return {...action,status:'applied',result:{id:action.id,removed:true}}
  return reply('pending')
}
