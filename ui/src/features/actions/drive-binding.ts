import type { WaitingRow } from './items.ts'
import type { LocalTest } from './test-locally.ts'

const screens=new WeakMap<Element,readonly WaitingRow[]>()
const cards=new WeakMap<Element,{row:WaitingRow;discuss:()=>void}>()
const previews=new WeakMap<Element,{generation:number;info:LocalTest|null;loading:boolean;labels:readonly string[];refresh:()=>void}>()
export function bindActionScreen(node:Element,rows:readonly WaitingRow[]) {screens.set(node,rows);return ()=>{screens.delete(node)}}
export function bindActionCard(node:Element,binding:{row:WaitingRow;discuss:()=>void}) {cards.set(node,binding);return ()=>{cards.delete(node)}}
export function bindLocalTest(node:Element,binding:NonNullable<ReturnType<typeof committedLocalTest>>) {previews.set(node,binding);return ()=>{previews.delete(node)}}
export const committedActionScreen=(node:Element)=>screens.get(node)
export const committedActionCard=(node:Element)=>cards.get(node)
export const committedLocalTest=(node:Element)=>previews.get(node)
