import type { RefCallback } from 'react'

/** The mounted shell components—not arbitrary elements that happen to have a similar ARIA role—enroll here. */
export type NativeMenuEvidence =
  | {kind:'trigger';id:string;label:string;method:'ellipsis';version?:string}
  | {kind:'trigger';id:string;label:string;method:'status';version?:string;open:()=>void;close:()=>void}
  | {kind:'popup';id:string}
  | {kind:'item';key:string;label:string;policy?:'choose'|'handoff'|'submenu';version?:string;draft?:string;target?:string}
const mounted = new WeakMap<HTMLElement,NativeMenuEvidence>()
export const nativeMenuEvidence = (node:HTMLElement) => mounted.get(node)
export function nativeMenuRef(evidence:NativeMenuEvidence):RefCallback<HTMLElement> {
  return node=>{
    if(!node)return
    mounted.set(node,evidence)
    return ()=>{if(mounted.get(node)===evidence)mounted.delete(node)}
  }
}
