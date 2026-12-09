const exact = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const id = v => typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(v);
export const isRoutineHandoff = v => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export const isNativeRunId = v => typeof v === 'string' && /^once:[a-f0-9]{64}$/.test(v);
const ops = ['run','enable','disable','confirm'];
export const ROUTINE_OUTCOME_HELP = 'routines outcome OP ID HANDOFF [--json] (read the exact native Run/Confirm/Enable/Disable handoff; never executes a control)';
export function isRoutineOutcomeAction(v) {
  return exact(v,['kind','id','op','handoff']) && v.kind === 'routine-outcome' && id(v.id) && ops.includes(v.op) && isRoutineHandoff(v.handoff);
}
export function parseRoutineOutcomeArgs(args) {
  const words = [...args]; const json = words.at(-1) === '--json'; if (json) words.pop();
  const action = {kind:'routine-outcome',op:words[1],id:words[2],handoff:words[3]};
  if (words.length !== 4 || words[0] !== 'outcome' || !isRoutineOutcomeAction(action)) throw Error(`Usage: hobkin ${ROUTINE_OUTCOME_HELP}`);
  return {action,json};
}
export function matchesRoutineOutcome(action,v) {
  if (!isRoutineOutcomeAction(action) || !exact(v,v?.status==='run-returned'?['id','op','handoff','status','runId']:v?.status==='switch-saved'?['id','op','handoff','status','enabled','definition']:['id','op','handoff','status']) || v.id!==action.id || v.op!==action.op || v.handoff!==action.handoff) return false;
  if (v.status==='unobserved') return true;
  if (v.op==='enable'||v.op==='disable') return ['pending','refused'].includes(v.status) || v.status==='switch-saved' && v.enabled===(v.op==='enable') && typeof v.definition==='string' && /^[a-f0-9]{64}$/.test(v.definition);
  return ['pending','refused'].includes(v.status) || v.op==='run' && v.status==='run-returned' && isNativeRunId(v.runId) || v.op==='confirm' && v.status==='deleted';
}
export function matchesRoutineOutcomeView(action,v) {
  return exact(v,['screen','revision','visible','focus','overlay','selection','overlayStack','routineOutcome']) && v.screen==='routines' && Number.isSafeInteger(v.revision) && v.revision>=0 && v.visible===true && v.focus===null && v.overlay===null && v.selection===null && Array.isArray(v.overlayStack) && !v.overlayStack.length && matchesRoutineOutcome(action,v.routineOutcome);
}
