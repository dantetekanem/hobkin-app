import { realpathSync, lstatSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileVersion } from '../file-version.mjs';
import { chosenProjects, isGoal, paths, readItems, readMode } from './store.mjs';
import * as yolo from './yolo.mjs';
import { READY_KEY } from './yolo-parts.mjs';
import { ALL_PROJECTS_ONLY, HIGHEST_RATE, LOWEST_RATE, RULE_DEFAULTS, everyProjectPatch, projectPatch, projectRulesOf, rulesOf } from './yolo-rules.mjs';

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const keyOf = v => typeof v === 'string' && Object.hasOwn(RULE_DEFAULTS, v);
const safeString = v => typeof v === 'string' && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const validValue = v => v === null || typeof v === 'boolean' || typeof v === 'number' && Number.isFinite(v)
  || safeString(v) || Array.isArray(v) && v.every(safeString);
export function isYoloSettingsRequest(r) {
  if (!plain(r) || !['show','switch','propose','inherit'].includes(r.action) || !Object.hasOwn(r,'project') || !(r.project === null || typeof r.project === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(r.project))) return false;
  if (r.action === 'show') return Object.keys(r).length === 2;
  if (Object.hasOwn(r,'confirm') && (typeof r.confirm !== 'string' || !/^[a-f0-9-]{36}$/.test(r.confirm))) return false;
  const keys = ['action','project', ...(Object.hasOwn(r,'confirm') ? ['confirm'] : []), ...(r.action === 'switch' ? ['on'] : r.action === 'inherit' ? ['key'] : ['key','value'])];
  if (Object.keys(r).length !== keys.length || !keys.every(key => Object.hasOwn(r,key))) return false;
  if (r.action === 'switch') return typeof r.on === 'boolean';
  if (!keyOf(r.key) || r.project !== null && ALL_PROJECTS_ONLY.includes(r.key)) return false;
  return r.action === 'inherit' ? r.project !== null : validValue(r.value);
}

const projectView = p => ({slug:p.slug,name:p.name ?? p.slug,path:p.path ?? null,remote:p.remote ?? null,kind:isGoal(p) ? 'goal' : 'code'});
const folderIdentity = p => {
  if (!p.path) return null;
  try { const path = realpathSync(p.path), s = statSync(path); return s.isDirectory() ? {path,dev:s.dev,ino:s.ino} : null; } catch { return null; }
};
function scope(root, mode, globalOn, project, allRules) {
  if (!project) return {project:null,on:globalOn,effectiveOn:globalOn,rules:allRules,overrides:[]};
  if (isGoal(project)) return {project:projectView(project),eligible:false};
  const on = yolo.yoloOnProject(root, project.slug, mode);
  const own = projectRulesOf(mode, project.slug);
  return {project:projectView(project),eligible:true,on,effectiveOn:globalOn && on,rules:{...allRules,...own},overrides:Object.keys(own)};
}

/** Use the same pure validation and patch as the native setter; no file or queue writes in inspection. */
export function inspectYoloSettings(root, request) {
  if (!isYoloSettingsRequest(request)) return {status:'invalid'};
  const mode = readMode(root), projects = chosenProjects(root);
  const project = request.project === null ? null : projects.find(p => p.slug === request.project);
  if (request.project && !project) return {status:'stale'};
  if (typeof yolo.yoloOnProject !== 'function' || typeof yolo.setYoloProject !== 'function' || typeof yolo.setYoloRules !== 'function') {
    const legacy = typeof yolo.readYolo === 'function' ? yolo.readYolo(root) : null;
    return {status:'unsupported',legacy,reason:'This host has no current per-project switches and typed gates. Open its native YOLO page for the controls it offers.'};
  }
  const {on:globalOn,rate} = yolo.readYolo(root, mode);
  const allRules = rulesOf(root, null, mode);
  const current = scope(root,mode,globalOn,project,allRules);
  const peers = project ? [] : projects.map(p=>scope(root,mode,globalOn,p,allRules));
  const shown = {current,peers,globalOn,workEnabled:mode.enabled === true,rate,rateRange:{lowest:LOWEST_RATE,highest:HIGHEST_RATE},globalOnly:ALL_PROJECTS_ONLY,legacySwitches: !mode.yoloProjects || typeof mode.yoloProjects !== 'object' || Array.isArray(mode.yoloProjects)};
  if (request.action === 'show') return {status:'read',shown};
  if (project && isGoal(project)) return {status:'unsupported',reason:'A goal has nothing to merge, so YOLO mode does nothing there.'};
  if (project?.path && !folderIdentity(project)) return {status:'unsupported',reason:'The current project folder cannot be identified exactly.'};
  let nextMode = mode, nextOn = globalOn;
  try {
    if (request.action === 'switch') {
      if (!project) nextOn = request.on;
      // A global flip settles legacy project switches before it changes the global switch.
      const settled = shown.legacySwitches ? Object.fromEntries(projects.map(p=>[p.slug,yolo.yoloOnProject(root,p.slug,mode)])) : mode.yoloProjects;
      nextMode = {...mode,...(project || globalOn !== nextOn ? {yoloProjects:project ? {...settled,[project.slug]:request.on} : settled} : {})};
    } else {
      const change = request.action === 'inherit' ? {same:[request.key]} : {[request.key]:request.value};
      if (project) nextMode = {...mode,yoloProjectRules:projectPatch(mode,project.slug,change)};
      else {
        const {rules,rate,reviewPulls} = everyProjectPatch(mode,change);
        nextMode = {...mode,yolo:{...mode.yolo,rules,...(rate === undefined ? {} : {rate})},...(reviewPulls === undefined ? {} : {reviewPulls})};
      }
    }
  } catch { return {status:'invalid'}; }
  const field = request.action === 'switch' ? 'switch' : request.key;
  const toChange = (before,after) => {
    if (before.eligible === false) return [];
    if (field === 'switch') return [{project:before.project,before:{on:before.on,effectiveOn:before.effectiveOn},after:{on:after.on,effectiveOn:after.effectiveOn}}];
    return [{project:before.project,before:{value:before.rules[field],override:before.overrides.includes(field)},after:{value:after.rules[field],override:after.overrides.includes(field)}}];
  };
  const nextAllRules = rulesOf(root, null, nextMode);
  const diff = [...toChange(current,scope(root,nextMode,nextOn,project,nextAllRules)), ...peers.flatMap((p,i)=>toChange(p,scope(root,nextMode,nextOn,projects[i],nextAllRules)))];
  // A version includes the underlying chosen projects, mode and each readiness item file. No repository contents are read.
  const targets = project && request.action !== 'switch' ? [project] : projects;
  const files = [join(root,'work','mode.json'),join(root,'work','projects.jsonl'), ...targets.map(p=>paths(root,p.slug).items)];
  if (files.some(f=> {const s=lstatSync(f,{throwIfNoEntry:false}); return s && !s.isFile();})) return {status:'unsupported'};
  let effect = 'Native settings only; future YOLO passes may use these gates.';
  if (request.action === 'switch') {
    const readiness = p => readItems(root,p.slug).find(item=>item.key === READY_KEY);
    const preparing = nextOn && (!project || request.on) ? projects.filter(p=>!isGoal(p) && yolo.yoloOnProject(root,p.slug,nextMode) && !readiness(p)).map(p=>p.slug) : [];
    const item = project && readiness(project);
    const rowKey = item && `item:${project.slug}:${item.id}`;
    const row = item && (!request.on && ['open','stuck'].includes(item.state) ? ` Set aside pending readiness for ${project.slug}.` : request.on && mode.queueSkipped.includes(rowKey) ? ` Return pending readiness for ${project.slug} to the queue.` : '');
    effect = `Native switch: ${preparing.length ? `File readiness work for ${JSON.stringify(preparing)}.` : 'No new readiness work expected.'}${row || ''} Running work is not stopped. With Work and YOLO on, future eligible changes may merge and deploy automatically.`;
  }
  const homeIdentity = folderIdentity({path:root});
  if (!homeIdentity) return {status:'unsupported',reason:'The selected Work data root cannot be identified exactly.'};
  const identity = {homeIdentity,mode,projects,folders:targets.map(folderIdentity),versions:files.map(fileVersion),diff,effect};
  return {status:'preview',shown,field,diff,effect,identity};
}

/** Only a guarded native host confirmation may enter this setter path. */
export function applyYoloSettings(root, request, guard) {
  guard();
  if (request.action === 'switch') return request.project === null ? yolo.setYolo(root,{on:request.on}) : yolo.setYoloProject(root,request.project,request.on);
  const change = request.action === 'inherit' ? {same:[request.key]} : {[request.key]:request.value};
  return yolo.setYoloRules(root,request.project,change);
}
