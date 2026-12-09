import { isReportWindowId } from './report-window-contract.mjs';
const shape = (v,...keys) => !!v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
const count = v => Number.isSafeInteger(v) && v>=0;
const destination = d => shape(d,'kind','id') && (d.kind==='screen' ? d.id==='actions' : d.kind==='report' ? isReportWindowId(d.id) : ['agent','routine'].includes(d.kind) && typeof d.id==='string' && d.id.length>0 && d.id.length<=256 && !/[\x00-\x1f\x7f]/.test(d.id));
const row = r => shape(r,'label','detail','destination') && typeof r.label==='string' && typeof r.detail==='string' && (r.destination===null || destination(r.destination));
export const isBriefingAction = v => shape(v,'kind') && v.kind==='report-briefing';
export function isBriefingView(v) {
  if (!shape(v,'screen','revision','visible','focus','overlay','selection','overlayStack','reportBriefing') || v.screen!=='reports' || !count(v.revision) || v.visible!==true || v.focus!==null || v.overlay!==null || v.selection!==null || !Array.isArray(v.overlayStack) || v.overlayStack.length) return false;
  const r=v.reportBriefing;
  return shape(r,'headline','sinceLastLook','attention','attentionMore','days','now','agentsMore','catchUpOffered') && typeof r.headline==='string' && (r.sinceLastLook===null || row(r.sinceLastLook)) && Array.isArray(r.attention) && r.attention.length<=5 && r.attention.every(row) && count(r.attentionMore) && Array.isArray(r.days) && r.days.length===7 && r.days.every(row) && Array.isArray(r.now) && r.now.length>0 && r.now.every(row) && count(r.agentsMore) && typeof r.catchUpOffered==='boolean';
}
