const keys = (v, names) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v,k));
const text = (v, max=2048) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\p{Cc}\p{Cf}]/u.test(v);
const responses = ['still','end','snooze','dismiss'];
const permission = ['unknown','unavailable','granted','denied','prompt'];
const noticeKinds = ['question','item','hobkin','review','notice','digest'];
const destinations = ['question','item','hobkin','review','actions','chat'];
const actionId = value => text(value,2048) && /^alert:[A-Za-z0-9%_.~!()*'\-]+$/.test(value);
// Visible alert words can include joined emoji. An empty notification line is also a legitimate read.
const display = (value,required) => typeof value==='string' && value.length<=2048 && (!required||value.length>0) && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(value);
export function isAlertWindowAction(a) {
  if (a?.kind !== 'alerts') return false;
  if (['status','list'].includes(a.op)) return keys(a,['kind','op']);
  if (a.op === 'open') return keys(a,['kind','op','id']) && actionId(a.id);
  return a.op === 'respond' && keys(a,['kind','op','id','response']) && actionId(a.id) && responses.includes(a.response);
}
export const ALERTS_HELP = `  alerts status | list [--json]  read current window alerts, cached macOS permission, routine choices and quiet hours\n  open alert ID  reveal the exact current notice or alert banner\n  alerts respond ID still|end|snooze|dismiss  focus the offered native control; the human must act\n    Still/End answers the exact focus run; Snooze/Dismiss is local to the window. None are submitted by CLI.\n    Notification rows are current needs, not proof of delivery.\n`;
export function parseAlertsWindow(command,args) {
  const w=[...args];
  const invalid=()=>{throw Error('Invalid alert operation. Run hobkin alerts --help.')};
  if(command==='alerts' && w.length===1 && ['help','-h','--help'].includes(w[0]))return {help:true};
  let json=false;
  if(w.at(-1)==='--json'){w.pop();json=true}
  let action;
  if(command==='open' && w.shift()==='alert' && w.length===1)action={kind:'alerts',op:'open',id:w[0]};
  else if(command==='alerts' && w.length===1)action={kind:'alerts',op:w[0]};
  else if(command==='alerts' && w.length===3 && w[0]==='respond')action={kind:'alerts',op:'respond',id:w[1],response:w[2]};
  if(!isAlertWindowAction(action))invalid();
  return {action,json};
}
const finite = x => typeof x==='number' && Number.isFinite(x);
const bool = x => typeof x==='boolean';
const clock = x => typeof x==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x);
const validRoutine = p => keys(p,['routineId','enabled','approvedAt','chime']) && text(p.routineId) && bool(p.enabled) && (p.approvedAt===null ? p.chime===false : Number.isSafeInteger(p.approvedAt)&&p.approvedAt>0) && bool(p.chime);
const validDestination = d => d && destinations.includes(d.to) && (['item','hobkin','review'].includes(d.to) ? keys(d,['to','id']) && text(d.id) : keys(d,['to']));
const validResponseList = a => Array.isArray(a) && a.every(x=>responses.includes(x)) && new Set(a).size===a.length;
function rowOk(r) {
  if (!actionId(r?.id) || !display(r.title,true) || !display(r.body,false)) return false;
  if (r.kind==='focus-check' || r.kind==='routine') return keys(r,['id','kind','title','body','routineId','runId','blockId','driftId','at','expiresAt','state','responses']) && ['routineId','runId','blockId','driftId'].every(k=>text(r[k])) && finite(r.at) && finite(r.expiresAt) && r.expiresAt>r.at && ['pending','banner','expired','unapproved','not-offered'].includes(r.state) && validResponseList(r.responses) && (['pending','banner'].includes(r.state) ? JSON.stringify(r.responses)===JSON.stringify(r.kind==='routine'?['dismiss']:['still','end','snooze']) : r.responses.length===0);
  return keys(r,['id','kind','title','body','needId','destination','reach']) && noticeKinds.includes(r.kind) && text(r.needId) && validDestination(r.destination) && ['chime','soft','cue'].includes(r.reach) && r.destination.to===(['notice','digest'].includes(r.kind)?'chat':r.kind) && (r.kind!=='item'||r.destination.id===r.needId);
}
function receiptOk(r) {
  return keys(r,['op','home','connection','permission','sound','quietHours','routines','rows','navigation']) && ['status','list','open','respond'].includes(r.op) && text(r.home) && Number.isSafeInteger(r.connection) && r.connection>=0 && permission.includes(r.permission) && bool(r.sound) && keys(r.quietHours,['enabled','start','end','suppressingChime']) && bool(r.quietHours.enabled) && clock(r.quietHours.start) && clock(r.quietHours.end) && bool(r.quietHours.suppressingChime) && Array.isArray(r.routines) && r.routines.every(validRoutine) && new Set(r.routines.map(p=>p.routineId)).size===r.routines.length && Array.isArray(r.rows) && r.rows.every(rowOk) && new Set(r.rows.map(row=>row.id)).size===r.rows.length;
}
export function matchesAlertWindowReceipt(action, value) {
  const r=value?.screen==='alerts'?value.alerts:value;
  if(!isAlertWindowAction(action)||!receiptOk(r)||r.op!==action.op)return false;
  if(action.op==='list'||action.op==='status')return r.navigation===null;
  const row=r.rows.find(row=>row.id===action.id);
  if(!row || !r.navigation || r.navigation.id!==row.id)return false;
  if(action.op==='open')return keys(r.navigation,['id','status']) && r.navigation.status==='revealed' && (!row.responses || row.state==='banner');
  const effect=action.response==='snooze'?'local-snooze':action.response==='dismiss'?'local-dismiss':'focus-answer';
  return keys(r.navigation,['id','status','response','effect']) && r.navigation.status==='human-handoff' && r.navigation.response===action.response && r.navigation.effect===effect && row.state==='banner' && row.responses?.includes(action.response);
}
export function isAlertWindowView(view) {
  if(!keys(view,['screen','revision','visible','focus','overlay','selection','alerts']) || view.screen!=='alerts'||!Number.isSafeInteger(view.revision)||view.revision<0||typeof view.visible!=='boolean'||view.focus!==null||view.overlay!==null||view.selection!==null)return false;
  const r=view.alerts;
  if(!['status','list'].includes(r?.op)&&view.visible!==true)return false;
  return matchesAlertWindowReceipt({kind:'alerts',op:r?.op,...(['open','respond'].includes(r?.op)?{id:r.navigation?.id}:{}),...(r?.op==='respond'?{response:r.navigation?.response}:{})},r);
}
