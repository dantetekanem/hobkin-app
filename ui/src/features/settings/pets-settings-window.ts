import { isPetsAction, type PetsAction, type PetsList, type PetsReceipt } from 'hobkin/src/cli/pets-settings-contract.mjs'
import { PET_LIMIT, petKey, type PetDesign } from '../../avatar/custom-pet.ts'
import { PET_CHOICES, PET_CHOICE_LABEL, type PetChoice } from '../../avatar/pets.ts'
import { overlayOpen } from '../../app/key-page.ts'
import { useView } from '../../app/view-store.ts'
import { hostStore } from '../../lib/host/client.ts'
import { applyLiveSettings } from './live-window.ts'
import { mountedSettingsTarget } from './section-navigation.ts'
import { useSettings } from './store.ts'

/** A content reference changes when a saved drawing is replaced, even if its slug stays the same. */
async function version(ref: PetChoice, design?: PetDesign): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([ref, design ?? null]))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('')
}

export async function readPetChoices(state: Pick<ReturnType<typeof useSettings.getState>, 'pet'|'customPets'>): Promise<PetsList> {
  const choices: PetsList['choices'] = await Promise.all([
    ...PET_CHOICES.map(async ref => ({ref, name:PET_CHOICE_LABEL[ref], source:ref==='none'?'none' as const:'built-in' as const, version:await version(ref)})),
    ...state.customPets.map(async design => ({ref:petKey(design), name:design.name, source:'saved' as const, version:await version(petKey(design), design)})),
  ])
  return {current:state.pet, limit:PET_LIMIT, choices}
}

type Handoff = Extract<PetsAction, {kind:'pets-request'|'pets-preview'}>
type Preview = Extract<PetsAction, {kind:'pets-preview'}>
/** Identity of the exact request committed to a native preview section. */
export const paintedPetPreviews = new WeakMap<Element,Preview>()
const mounted = new Map<HTMLElement,(action:Handoff)=>boolean>()
/** The native tile owns the temporary preview and request edit; no chat or draft access here. */
export function registerPetControls(node: HTMLElement, receive: (action:Handoff)=>boolean): () => void {
  mounted.set(node,receive)
  return () => { if(mounted.get(node)===receive) mounted.delete(node) }
}

export async function applyPetsSettings(action: PetsAction, signal: AbortSignal): Promise<PetsReceipt> {
  const reply = (status:'pending'|'unavailable'|'stale'):PetsReceipt => ({...action,status})
  if (!isPetsAction(action) || signal.aborted) return reply('unavailable')
  const host = hostStore.getState()
  const opened = await applyLiveSettings({kind:'open-settings',section:'pet'},signal)
  if (opened.status!=='applied') return reply(opened.status==='pending'?'pending':'unavailable')
  const section = mountedSettingsTarget(document,'pet')
  const current = () => useView.getState().screen==='settings' && !useView.getState().spotlight && !useView.getState().veil && !overlayOpen(document) && !signal.aborted && !document.hidden && document.hasFocus() && hostStore.getState().link==='open' && hostStore.getState().epoch===host.epoch && hostStore.getState().home===host.home && !!section && section.isConnected && document.activeElement===section && mountedSettingsTarget(document,'pet')===section
  if (!current()) return reply('unavailable')
  const drawn = (node:Element) => {
    if (!node.isConnected || !node.getClientRects().length || node.closest('[hidden],[inert],[aria-hidden="true"],[data-base-ui-inert]')) return false
    for (let parent:Element|null=node;parent;parent=parent.parentElement) {
      const style=parent.ownerDocument.defaultView?.getComputedStyle(parent)
      if (style && (style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)) return false
    }
    return true
  }
  const visibleControls = () => [...mounted].filter(([node]) => section!.contains(node) && drawn(node))
  const tile = visibleControls()
  if (tile.length!==1) return reply('unavailable')
  const [tileNode,handoff] = tile[0]!
  if (action.kind==='pets-request') return handoff(action) ? {...action,status:'pending',result:{handoff:true}} : reply('pending')
  const state = useSettings.getState()
  const choices = await readPetChoices(state)
  const controlsNow = visibleControls()
  if (!current() || controlsNow.length!==1 || controlsNow[0]![0]!==tileNode || controlsNow[0]![1]!==handoff) return reply('unavailable')
  if (state.pet!==useSettings.getState().pet || state.customPets!==useSettings.getState().customPets) return reply('stale')
  if (action.kind==='pets-list') return {...action,status:'applied',result:choices}
  if (choices.choices.find(choice=>choice.ref===action.ref)?.version!==action.version) return reply('stale')
  if (action.kind==='pets-preview') {
    if (!handoff(action)) return reply('unavailable')
    // The callback only stages state. A positive receipt requires a later native commit.
    const until = performance.now()+750
    while (performance.now()<until) {
      await new Promise<void>(resolve=>setTimeout(resolve,16))
      if (performance.now()>=until) break
      if (!current()) return reply('unavailable')
      const controls = visibleControls()
      if (controls.length!==1 || controls[0]![0]!==tileNode || controls[0]![1]!==handoff) return reply('unavailable')
      if (state.pet!==useSettings.getState().pet || state.customPets!==useSettings.getState().customPets) return reply('stale')
      const previews = [...tileNode.querySelectorAll('[data-pet-mood-preview]')].filter(drawn)
      if (previews.length===1 && paintedPetPreviews.get(previews[0]!)===action) return {...action,status:'applied',result:{previewOnly:true}}
    }
    return reply(signal.aborted?'unavailable':'pending')
  }
  if (action.kind==='pets-use') state.setPet(action.ref)
  else state.removePet(action.ref.slice('custom:'.length))
  const after = useSettings.getState()
  if (!current()) return reply('unavailable')
  if (action.kind==='pets-use' ? after.pet!==action.ref : after.customPets.some(p=>petKey(p)===action.ref) || after.pet!==(state.pet===action.ref?'none':state.pet)) return reply('unavailable')
  return {...action,status:'applied',result:{current:after.pet}}
}
