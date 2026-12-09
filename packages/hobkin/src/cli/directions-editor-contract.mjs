// This contract cannot transport Directions text, path, version, or draft length.
export const DIRECTIONS_EDITOR_HELP = 'directions-editor status | close|stay|discard|revert|reload --revision ID (private destructive controls are human handoffs)';
const ops=['status','close','stay','discard','revert','reload'];
const controls=ops.slice(1);
const shape=(v,...fields)=>!!v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===fields.length && fields.every(k=>Object.hasOwn(v,k));
const revision=v=>typeof v==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export function isDirectionsEditorAction(a) {
  return a?.kind==='directions-editor' && ops.includes(a.op) && (a.op==='status'?shape(a,'kind','op'):shape(a,'kind','op','revision') && revision(a.revision));
}
export function parseDirectionsEditorArgs(args) {
  const [op,flag,id]=args;
  const action=op==='status' && args.length===1?{kind:'directions-editor',op}:args.length===3 && flag==='--revision'?{kind:'directions-editor',op,revision:id}:null;
  if (!isDirectionsEditorAction(action)) throw Error('Expected directions-editor status or a currently offered control with --revision ID.');
  return action;
}
function observed(r) {
  return shape(r,'revision','controls') && revision(r.revision) && Array.isArray(r.controls) && new Set(r.controls).size===r.controls.length && r.controls.every(value=>controls.includes(value));
}
export function isDirectionsEditorReceipt(r) {
  if (!r || typeof r!=='object') return false;
  const {status,result,...action}=r;
  if (!isDirectionsEditorAction(action)) return false;
  if (['stale','pending','unavailable'].includes(status) && !Object.hasOwn(r,'result')) return true;
  if (status==='pending') return ['close','discard','revert','reload'].includes(action.op) && shape(result,'handoff') && result.handoff===true;
  return status==='applied' && (action.op==='status'?observed(result):['stay','close'].includes(action.op) && shape(result,'effect') && result.effect===(action.op==='close'?'warned':'stayed'));
}
export function matchesDirectionsEditorReceipt(a,r) {
  return isDirectionsEditorAction(a) && isDirectionsEditorReceipt(r) && r.kind===a.kind && r.op===a.op && r.revision===a.revision;
}
