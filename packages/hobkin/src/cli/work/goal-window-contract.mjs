const slug = v => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(v) && v.length <= 60 && (!v.endsWith('-') || v.length===60);
const id = v => typeof v === 'string' && /^[0-9a-f]{6}$/.test(v);
const planner = v => typeof v === 'string' && /^[0-9a-f]{8}$/.test(v);
const own = (v,k) => Object.hasOwn(v,k);
const shape = (v,req,opt=[]) => !!(v && typeof v === 'object' && !Array.isArray(v) && req.every(k=>own(v,k)) && Object.keys(v).every(k=>req.includes(k)||opt.includes(k)));
export function isUiDriveGoalWindowAction(v) {
  return shape(v,['kind','screen','project','goal'],['planner']) && v.kind==='open-goal-window' && v.screen==='project' && slug(v.project) && id(v.goal) && (!own(v,'planner')||v.planner===true);
}
export function isGoalWindowReceipt(v) {
  return shape(v,['screen','project','goal'],['planner']) && v.screen==='project' && slug(v.project) && id(v.goal) && (!own(v,'planner')||planner(v.planner));
}
export function matchesGoalWindowReceipt(action,receipt) {
  return isUiDriveGoalWindowAction(action)&&isGoalWindowReceipt(receipt)&&action.project===receipt.project&&action.goal===receipt.goal&&own(action,'planner')===own(receipt,'planner');
}
export function parseOpenGoalArgs(args) {
  const invalid=()=>{throw Error('Invalid open project goal command. Use open project PROJECT --goal GOAL [--planner].');};
  const [screen,project,...tail]=args;
  const action={kind:'open-goal-window',screen,project};
  let json=false;
  for(let i=0;i<tail.length;i++){
    const flag=tail[i];
    if(flag==='--json'&&!json){json=true;continue;}
    if(flag==='--goal'&&!own(action,'goal')){action.goal=tail[++i];continue;}
    if(flag==='--planner'&&!own(action,'planner')){action.planner=true;continue;}
    invalid();
  }
  if(!isUiDriveGoalWindowAction(action))invalid();
  return {action,json};
}
