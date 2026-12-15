import { commitOf } from '../evidence.mjs';
import { findProject } from '../names.mjs';
import { isGoal, paths } from '../store.mjs';
import { catalogAt, readApprovals, setApproval } from './catalog.mjs';
import { fullHead, inspectBatch } from './evidence.mjs';
import { performanceOf, replayFinding, runBatch } from './worker.mjs';

export const VERIFY_HELP = `hobkin work verify catalog PROJECT [FULL_COMMIT] [--bound]
  hobkin work verify status PROJECT [FULL_COMMIT]
  hobkin work verify approve PROJECT RULE DIGEST [--browser]
  hobkin work verify revoke PROJECT RULE
  hobkin work verify run PROJECT [FULL_COMMIT [RULE]]
  hobkin work verify replay PROJECT RULE FULL_COMMIT`;

export async function verificationCommand(root, [action, reference, ...args], { env = process.env, check } = {}) {
  if (!action || action === 'help') return { usage: VERIFY_HELP };
  const project = findProject(root, reference);
  if (isGoal(project) || project.state !== 'chosen') throw Error('Choose an active code project.');
  const { slug } = project;
  const repo = project.path ?? paths(root, slug).clone;
  const mutating = ['approve', 'revoke', 'run', 'replay'].includes(action);
  if (mutating && (env.HOBKIN_TURN || env.HOBKIN_WORK_START_PIPE)) throw Error('Only the user can approve or request verification runs.');
  const usage = () => { throw Error(VERIFY_HELP); };
  const boundOnly = action === 'catalog' && args.at(-1) === '--bound';
  if (boundOnly) args.pop();
  if (action === 'revoke') {
    if (args.length !== 1 || !Object.hasOwn(readApprovals(root, slug), args[0])) throw Error('Name a currently approved rule.');
    setApproval(root, slug, { id: args[0] }, false);
    return { ok: true, message: `Revoked ${args[0]} on ${slug}.` };
  }
  if ((!mutating && !['catalog', 'status'].includes(action)) || args.length > (action === 'approve' ? 3 : mutating ? 2 : 1)) usage();
  if (action === 'replay' && args.length !== 2) usage();
  const requested = action === 'approve' ? undefined : args[action === 'replay' ? 1 : 0];
  if (requested != null && !fullHead(requested)) throw Error('Use a full commit hash.');
  const head = requested ?? commitOf(repo, 'HEAD');
  if (!head) throw Error('No committed revision to verify.');
  const target = { root, slug, repo, head };
  if (action === 'status') return { ...inspectBatch(target), performance: performanceOf(root, slug) };
  if (requested && commitOf(repo, head) !== head) throw Error('The requested commit is not available locally.');
  const rules = await catalogAt(repo, head);
  if (action === 'catalog') {
    const approved = readApprovals(root, slug);
    const listed = boundOnly ? rules.filter(rule => rule.engine) : rules;
    return { head, rules: listed.map(rule => ({ ...rule, approved: approved[rule.id] === rule.digest })) };
  }
  if (action === 'approve') {
    const [id, digest, flag] = args;
    const rule = rules.find(row => row.id === id);
    if (!rule?.engine) throw Error('Choose an executable property from the catalogue.');
    if (rule.digest !== digest) throw Error('The digest must match the current rule and adapter. Read the catalogue again.');
    if (rule.engine === 'bombadil' && flag !== '--browser') throw Error('Browser verification requires explicit --browser approval.');
    if (rule.engine !== 'bombadil' && flag) usage();
    setApproval(root, slug, rule, true);
    return { ok: true, message: `Approved ${id} on ${slug} for idle Work and explicit checks.`, head, digest };
  }
  if (action === 'replay') return replayFinding({ ...target, check, rules, id: args[0] });
  const id = args[1];
  const approved = readApprovals(root, slug);
  const selected = rules.filter(rule => (!id || id === rule.id) && rule.engine && rule.digest === approved[rule.id]);
  if (!selected.length) throw Error('No matching approved rule at this commit.');
  return runBatch({ ...target, check, rules: selected, retry: true, explicitRule: id });
}
