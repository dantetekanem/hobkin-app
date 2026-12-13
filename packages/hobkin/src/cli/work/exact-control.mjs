import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileVersion } from '../file-version.mjs';
import { planWork } from './plan.mjs';
import { answerAllowance, chooseProject, skipProject, setProjectIssues, issueMode, isGoal, currentRequest, paths, pendingCancels, pickNext, putBackInQueue, readMode, readProject, readState, requestCancel, setAgents, setDailyTokens, setWorkload, skipInQueue } from './store.mjs';

const projectTarget = project => ({slug:project.slug,name:project.name??project.slug,path:project.path??null,remote:project.remote??null,state:project.state,issues:issueMode(project)});

/** Read the actual underlying Work identities, never resolve a name/prefix. No writes or tick. */
export function inspectExactControl(root, director, request) {
  if (request.action === 'proposal' || request.action === 'issues') {
    const project = readProject(root, request.project);
    if (!project || project.slug !== request.project) return null;
    if (request.action === 'proposal' && (request.value === 'skip' ? project.state !== 'proposed' : !['proposed','skipped','dropped'].includes(project.state))) return null;
    if (request.action === 'issues' && (project.state !== 'chosen' || isGoal(project))) return null;
    let folder = null;
    if (project.path) {
      try { const path = realpathSync(project.path); const metadata=statSync(path); if (!metadata.isDirectory()) return null; folder = { path, dev:metadata.dev, ino:metadata.ino }; } catch { return null; }
    }
    return { identity: { project, folder, version: fileVersion(join(root,'work','projects.jsonl')) }, project: projectTarget(project) };
  }
  const modeVersion = fileVersion(join(root, 'work', 'mode.json'));
  const mode = readMode(root);
  const outlook = director.outlook();
  const running = (outlook.running ?? []).map(({ id, slug, item, planKey, startedAt }) => ({ id, slug, item, planKey, startedAt }));
  if (request.action === 'cancel') {
    const run = running.find(run => run.id === request.run);
    if (!run || pendingCancels(root).some(cancel => cancel.run === run.id)) return null;
    return { identity: run };
  }
  if (request.action === 'allow') {
    const allowance = currentRequest(mode);
    if (!allowance || allowance.at !== request.requestAt) return null;
    return { identity: { allowance, modeVersion }, proposed: allowance.proposed };
  }
  if (request.action === 'workload') return { identity: { mode, modeVersion } };
  const plan = planWork(root, outlook);
  const row = plan.entries.find(row => row.key === request.row);
  if (!row || (request.action === 'back' && !row.skipped) || (request.action === 'skip' && row.skipped)
    || (['start-now', 'run-next'].includes(request.action) && row.pickedNow)) return null;
  const project = row.slug ? readProject(root, row.slug) : null;
  // Recurring look rows keep their key while their underlying project history changes. Pin that history too.
  const queue = plan.entries.map(({ key, picked, pickedNow, skipped, item }) => ({ key, picked, pickedNow, skipped, item }));
  const files = [join(root, 'work', 'projects.jsonl'), join(root, 'work', 'discovery.jsonl')];
  if (row.slug) {
    const { project, items, state } = paths(root, row.slug);
    files.push(project, items, state);
  }
  const identity = { mode, modeVersion, versions: files.map(fileVersion), queue, running, project, state: row.slug ? readState(root, row.slug) : null, row: { key: row.key, kind: row.kind, focus: row.focus, item: row.item } };
  return request.action === 'start-now' ? { identity, start: { title: row.title, project: row.project } } : { identity };
}

/** All writes belong to the same runtime store. Run next and reorder must not call Director.tick. */
export function applyExactControl(root, director, request, guard) {
  if (request.action === 'start-now') return director.startExactNow(request.row, guard);
  guard();
  switch (request.action) {
    case 'proposal': { const current=request.value === 'take' ? chooseProject(root, request.project) : skipProject(root, request.project); if(current?.slug!==request.project||current.state!==(request.value==='take'?'chosen':'skipped')) throw Error('Project update unconfirmed.'); return { status:'updated',project:projectTarget(current) }; }
    case 'issues': { const current=setProjectIssues(root,request.project,request.value); if(current?.slug!==request.project||issueMode(current)!==request.value) throw Error('Issue policy unconfirmed.'); return {status:'updated',project:projectTarget(current)}; }
    case 'run-next': pickNext(root, request.row); return { status: 'queued' };
    case 'skip': skipInQueue(root, request.row); return { status: 'updated' };
    case 'back': putBackInQueue(root, request.row); return { status: 'updated' };
    case 'cancel': requestCancel(root, request.run); return { status: 'cancel-requested' };
    case 'allow': answerAllowance(root, request.accept, Date.now(), { expectedAt: request.requestAt }); return { status: 'updated' };
    case 'workload':
      if (request.setting === 'agents') setAgents(root, request.value);
      else if (request.setting === 'dailyTokens') setDailyTokens(root, request.value);
      else setWorkload(root, { [request.setting]: request.value });
      return { status: 'updated' };
    default: throw Error('Unsupported exact Work action.');
  }
}
