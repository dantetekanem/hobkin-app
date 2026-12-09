import { hostContext } from './named-commands.mjs';

export const PROJECT_GOAL_HELP = `  goal list PROJECT | goal show PROJECT GOAL
  goal add PROJECT WORDS [--preview]       save goal and start a planner (native confirmation)
  goal pause|resume|remove PROJECT GOAL [--preview]  exact goal; remove requires confirmation`;
const projectId = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(value) && value.length <= 60 && (!value.endsWith('-') || value.length === 60);
const goalId = value => typeof value === 'string' && /^[0-9a-f]{6}$/.test(value);
const hobkinId = value => typeof value === 'string' && /^[0-9a-f]{8}$/.test(value);
const invalid = () => { throw Error('Invalid Work goal command. Use exact project and goal IDs.'); };
export function parseWorkProjectGoals(args) {
  const [verb, action, project, ...words] = args;
  if (verb !== 'goal') return null;
  if (!projectId(project)) invalid();
  if (action === 'list') { if (words.length) invalid(); return { action, project }; }
  const preview = words.at(-1) === '--preview';
  if (preview) words.pop();
  if (action === 'add') {
    if (words.length !== 1 || !words[0].trim() || words[0].trim().length > 4000 || words[0].startsWith('--')) invalid();
    return { action, project, words: words[0].trim(), preview };
  }
  if (!['show','pause','resume','remove'].includes(action) || words.length !== 1 || !goalId(words[0]) || action === 'show' && preview) invalid();
  return { action, project, goal: words[0], ...(action === 'show' ? {} : { preview }) };
}
const bad = () => { throw Error('Invalid goal receipt. Inspect current state; no retry was made.'); };
const count = (n) => Number.isSafeInteger(n) && n >= 0;
function rows(body, command) {
  if (!Array.isArray(body.rows) || new Set(body.rows.map(row=>row.id)).size !== body.rows.length || command.goal && (body.rows.length !== 1 || body.rows[0].id !== command.goal)) bad();
  return body.rows.map(row=>{
    const { id, words, state, phase, tasks, hobkin, at, planner } = row;
    if (!goalId(id) || typeof words !== 'string' || !['active','paused'].includes(state) || !['planning','building','done','paused'].includes(phase) || !tasks || !['total','finished','working'].every(key=>count(tasks[key])) || tasks.finished+tasks.working>tasks.total || hobkin !== null && !hobkinId(hobkin) || typeof at !== 'string') bad();
    if (planner !== null && (!hobkin || !['working','waiting'].includes(planner?.state) || planner.waiting !== null && (typeof planner.waiting?.since !== 'string' || typeof planner.waiting?.seen !== 'boolean'))) bad();
    return { id, words, state, phase, tasks:{total:tasks.total,finished:tasks.finished,working:tasks.working}, hobkin, at, planner:planner && {state:planner.state,waiting:planner.waiting && {since:planner.waiting.since,seen:planner.waiting.seen}} };
  });
}
export async function runWorkProjectGoals(root, command) {
  const ctx = await hostContext(root);
  const { preview, ...intent } = command;
  const request = async payload => {
    const body = await ctx.request('/work/goal',{v:1,...intent,...payload});
    if (body.action !== intent.action || body.project !== intent.project || typeof body.epoch !== 'string' || !body.epoch) bad();
    return body;
  };
  const base = body => ({ok:true,home:body.home,epoch:body.epoch,action:body.action,project:body.project});
  if (preview === undefined) { const body = await request({}); return {...base(body),rows:rows(body,intent)}; }
  const observed = await request({preview:true});
  if (observed.status !== 'preview' || observed.preview !== true || !/^[a-f0-9-]{36}$/.test(observed.generation) || intent.goal && observed.goal !== intent.goal) bad();
  const receipt = {...base(observed),generation:observed.generation};
  if (preview) return {...receipt,status:'preview',preview:true,requested:intent};
  const body = await request({preview:false,generation:observed.generation});
  if (body.generation !== observed.generation || body.epoch !== observed.epoch || body.preview !== false) bad();
  if (intent.action === 'add') {
    if (body.status !== 'saved' || !goalId(body.goal) || !hobkinId(body.hobkin) || !(body.run === null || typeof body.run === 'string' && body.run)) bad();
    return {...receipt,status:'saved',preview:false,goal:body.goal,hobkin:body.hobkin,run:body.run,planner:body.run ? 'turn-admitted' : 'conversation-admitted-no-run'};
  }
  const state = {pause:'paused',resume:'active',remove:'removed'}[intent.action];
  if (body.status !== 'updated' || body.goal !== intent.goal || body.state !== state || !Array.isArray(body.dropped) || body.dropped.some(title=>typeof title !== 'string') || state !== 'removed' && body.dropped.length) bad();
  return {...receipt,status:'updated',preview:false,goal:body.goal,state,dropped:body.dropped};
}
