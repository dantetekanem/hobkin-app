export const PROJECT_SECTIONS = Object.freeze(['queue','working','waiting','merged','models','goals','readiness','run-guide']);
const slug = v => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(v) && v.length <= 60 && (!v.endsWith('-') || v.length === 60);
const worker = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const timestamp = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const offerRef = v => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const handoffSection = v => ['waiting','merged','readiness'].includes(v);
export function isProjectHandoffTarget(section,project,row,target) {
  if (!handoffSection(section) || !slug(project) || !text(row) || !text(target)) return false;
  if (section==='readiness') return /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(target);
  return target===`change:${section==='waiting'?row:`${project}:${row}`}` && target.startsWith(`change:${project}:`) && /^change:[a-z0-9-]+:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(target);
}
const offer = (v,destination) => shape(v,['ref','row','target']) && offerRef(v.ref) && isProjectHandoffTarget(destination.section,destination.project,v.row,v.target);
const own = (v,k) => Object.hasOwn(v,k);
const shape = (v,req,opt=[]) => v && typeof v === 'object' && !Array.isArray(v) && req.every(k=>own(v,k)) && Object.keys(v).every(k=>req.includes(k)||opt.includes(k));
export function isProjectWindowDestination(v) {
  if (v?.screen === 'world') return !!(shape(v,['screen'],['island','worker','startedAt']) && (!own(v,'island') || slug(v.island)) && (own(v,'worker') ? slug(v.island) && worker(v.worker) && timestamp(v.startedAt) : !own(v,'startedAt')));
  return !!(v?.screen === 'project' && shape(v,['screen','project'],['section','inspect','follow','row','target']) && slug(v.project) && (!own(v,'section') || PROJECT_SECTIONS.includes(v.section)) && (!own(v,'inspect') && !own(v,'follow') && !own(v,'row') && !own(v,'target') || handoffSection(v.section) && (own(v,'inspect') ? v.inspect === true && !own(v,'follow') && !own(v,'row') && !own(v,'target') : offerRef(v.follow) && isProjectHandoffTarget(v.section,v.project,v.row,v.target))));
}
export function isUiDriveProjectWindowAction(v) {
  if (!v || typeof v !== 'object' || v.kind !== 'open-project-window') return false;
  const {kind,...rest}=v;
  return isProjectWindowDestination(rest);
}
export function isProjectWindowReceipt(v) {
  if (!v || typeof v !== 'object') return false;
  const {offers,handoff,...destination}=v;
  if (!isProjectWindowDestination(destination)) return false;
  if (destination.inspect) return offers !== undefined && Array.isArray(offers) && offers.length <= 128 && offers.every(o=>offer(o,destination)) && new Set(offers.map(o=>o.ref)).size===offers.length && new Set(offers.map(o=>o.row)).size===offers.length && !own(v,'handoff');
  if (destination.follow) return !own(v,'offers') && offer(handoff,destination) && handoff.ref===destination.follow && handoff.row===destination.row && handoff.target===destination.target;
  return !own(v,'handoff') && !own(v,'offers');
}
export function matchesProjectWindowReceipt(action, receipt) {
  if (!isUiDriveProjectWindowAction(action) || !isProjectWindowReceipt(receipt)) return false;
  const {offers,handoff,...destination}=receipt;
  return Object.keys(action).length === Object.keys(destination).length+1 && Object.entries(destination).every(([k,v])=>action[k]===v);
}
export function parseOpenProjectArgs(args) {
  const invalid = () => { throw Error('Invalid open world/project command. Run hobkin open --help.'); };
  const [screen,...tail]=args;
  if (screen!=='world'&&screen!=='project') invalid();
  const action={kind:'open-project-window',screen};
  if (screen==='project') action.project=tail.shift();
  let json=false;
  for (let i=0;i<tail.length;i++) {
    const flag=tail[i];
    if (flag==='--json'&&!json) {json=true;continue;}
    if (flag==='--inspect'&&!own(action,'inspect')) {action.inspect=true;continue;}
    const key=({'--follow':'follow','--row':'row','--target':'target','--island':'island','--worker':'worker','--started-at':'startedAt','--section':'section'})[flag];
    if (!key||own(action,key)||typeof tail[i+1]!=='string'||tail[i+1].startsWith('-')) invalid();
    action[key]=tail[++i];
  }
  if (!isUiDriveProjectWindowAction(action)) invalid();
  return {action,json};
}
