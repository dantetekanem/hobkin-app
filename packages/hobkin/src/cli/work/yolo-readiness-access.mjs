import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readProject, readItems, readMode, readKeptJson, paths, isGoal, ownerView } from './store.mjs';
import { oneRead } from './one-read.mjs';
import { yoloProjectView, runReadiness } from './yolo.mjs';
import { READY_KEY } from './yolo-parts.mjs';
import { whyProjectWaits } from './controls.mjs';
import { readUnmerged, landingTip } from './unmerged.mjs';
import { knownDefaultBranch } from './tree.mjs';
import { fileVersion } from '../file-version.mjs';

const safePR = url => typeof url === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(url) ? url : null;
const sha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) ? value : null;

/** A read of the native status and evidence. Never files a readiness item, picks a row or runs a tick. */
export function inspectReadiness(root, slug) {
  return oneRead(() => {
    const project = readProject(root, slug);
    if (!project || project.state !== 'chosen' || isGoal(project)) return null;
    const mode = readMode(root);
    const runningAll = ownerView(root).running;
    const projectRuns = runningAll.filter(run => run.slug === slug);
    const view = yoloProjectView(root, project, { mode, runs: projectRuns });
    const files = paths(root, slug);
    const item = readItems(root, slug).find(row => row.key === READY_KEY);
    const saved = readKeptJson(join(files.directory, 'yolo.json'), null);
    const running = item && projectRuns.find(run => run.item === item.id);
    const activeRun = running?.id ?? null;
    const surveyHead = sha(readUnmerged(root).projects[slug]?.readAt?.tip);
    const hold = whyProjectWaits(root, project);
    const status = view.work === 'running' ? 'in-flight' : view.work === 'waiting' ? 'waiting-approval' : !view.on ? 'refused' : hold ? 'held' : view.work === 'queued' ? 'queued' : view.checkedAt ? 'saved' : 'not-checked';
    const parts = view.parts.map(({name,label,state,line,needed,blocks,action,item,pr}) => ({name,label,state,line,needed:needed===true,blocks:blocks===true,action:action??null,item:item??null,pr:safePR(pr)}));
    const links = {work: ['open','project',slug,'--section','readiness'], waiting: item && view.work==='waiting' ? ['open','project',slug,'--section','waiting'] : null, working: activeRun ? ['open','work','--section','working','--item',activeRun] : null, pr: safePR(item?.pr)};
    const result = {project:slug,name:view.name,status,ready:view.ready,work:view.work,activeRun,checkedAt:view.checkedAt,item:item?.id??null,needs:view.needs,parts,links,surveyHead,savedHead:null,reason:!view.on?'YOLO mode is off on this project.':hold??null};
    const repo = project.path ?? files.clone;
    let folder = null;
    try { const path=realpathSync(repo), stat=statSync(path); if(stat.isDirectory()) folder={path, dev:stat.dev, ino:stat.ino}; } catch { /* cannot pin a missing checkout */ }
    // The legacy readiness record has no verified head field. The survey tip is not evidence that the saved check ran there.
    const identity = {project,folder,item,saved,mode,result,versions:[fileVersion(join(root,'work','projects.jsonl')),fileVersion(files.items),fileVersion(join(files.directory,'yolo.json'))]};
    return {result,identity,folder};
  });
}

/** Uses the same local/default-branch tip as the survey. Does not fetch. Unknown head is not an eligible target. */
export async function readinessHead(folder) {
  const branch = await knownDefaultBranch(folder);
  const head = branch && sha(await landingTip(folder, branch));
  return head ? {branch,head} : null;
}

/** The native readiness queue admission, not a merge, deploy, or offline verifier. The owner runs its normal scheduler thereafter. */
export function admitReadiness(root, slug) {
  return runReadiness(root, slug);
}
