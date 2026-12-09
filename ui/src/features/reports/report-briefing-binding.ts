import type { BriefingReceipt } from 'hobkin/src/cli/report-briefing-contract.mjs'
import type { Report } from './report.ts'
export type BriefingDraw = {receipt:BriefingReceipt; list:readonly Report[]; read:ReadonlySet<string>}
const draws = new WeakMap<HTMLElement, BriefingDraw>()
export function commitBriefing(node:HTMLElement, draw:BriefingDraw) {
  draws.set(node,draw)
  return () => { if (draws.get(node)===draw) draws.delete(node) }
}
export const committedBriefing = (node:HTMLElement) => draws.get(node)
