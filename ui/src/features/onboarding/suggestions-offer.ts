import type { Card, CardChanges, ChangePart, GoalCards } from './cards.ts'
import { changeFields, checkChange, templateKey } from './cards.ts'

/** An edit applies to the mounted card only; it shares the native form's save,
 * preserves omitted fields, and never closes or replaces a human's unsaved edit. */
type Edit = { cadence?: string; exclusions?: string; answer?: string }
type Save = (edits: Record<ChangePart, string>) => void
export function appliedSuggestionEdit(card:Card, changes:CardChanges, edit:Edit): Record<ChangePart,string>|null {
  const fields = changeFields(card,changes)
  const value = (part:ChangePart) => fields.find(field=>field.part===part)?.start ?? ''
  if (edit.answer !== undefined && !fields.some(field=>field.part==='answer')) return null
  const edits = {often:edit.cadence ?? value('often'),skips:edit.exclusions ?? value('skips'),answer:edit.answer ?? value('answer')}
  return Object.values(edits).some(checkChange) || !edits.often.trim() ? null : edits
}
const offers = new WeakMap<HTMLElement,GoalCards>()
export function bindSuggestionOffer(node:HTMLElement,offer:GoalCards) {
  offers.set(node,offer)
  return ()=>{if(offers.get(node)===offer)offers.delete(node)}
}
export const suggestionOfferFor=(node:HTMLElement)=>offers.get(node)

const editors = new WeakMap<HTMLElement,{key:string;edit:(edit:Edit)=>boolean;answer:string|undefined}>()
export function bindSuggestionEdit(node:HTMLElement,card:Card,changes:CardChanges,save:Save) {
  const key=templateKey(card)
  const edit = (value:Edit) => {
    if (editors.get(node)?.edit!==edit || node.dataset.suggestionCard!==key || node.dataset.suggestionEditing==='true') return false
    const fields=appliedSuggestionEdit(card,changes,value);if(!fields)return false;save(fields);return true
  }
  const binding={key,edit,answer:changeFields(card,changes).find(field=>field.part==='answer')?.start}
  editors.set(node,binding)
  return ()=>{if(editors.get(node)===binding)editors.delete(node)}
}
const editorFor=(node:HTMLElement)=>{
  const binding=editors.get(node)
  return binding?.key===node.dataset.suggestionCard?binding:undefined
}
export const suggestionEditFor=(node:HTMLElement)=>editorFor(node)?.edit
/** Private mounted-state proof only; the answer never enters receipt or DOM attributes. */
export const suggestionAnswerFor=(node:HTMLElement)=>editorFor(node)?.answer
