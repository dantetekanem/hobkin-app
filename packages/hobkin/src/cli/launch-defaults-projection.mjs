import { PREFERENCE_UNSUPPORTED } from './ui-preferences-contract.mjs';

// These are saved window launch-form hints, not machine inventory or assignment authority.
// Mirror the accepted tags and bounds in extra-preferences.ts, last-compute.ts and pool.ts,
// but do not normalize missing or invalid values into window defaults.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => record(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const member = (value, choices) => choices.includes(value) ? value : 'unknown';
const path = value => typeof value === 'string' && value.length <= 4096 && value.startsWith('/') && !value.includes('\0');
const matches = (value, re) => typeof value === 'string' && re.test(value);
const maxRows = 32;
export const isLaunchHintKey = key => key === 'newHobkin' || key === 'lastCompute';

/** A mounted selection is not permission, and neither destination identities nor paths cross the bridge. */
export function isMountedLaunchHint(key, value) {
  const fields = ['form', 'engine', 'tier', 'folder', 'machine', 'subagents', 'workspace', 'source', 'admission'];
  return isLaunchHintKey(key) && record(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field)) &&
    (value.form === 'chat' || (key === 'lastCompute' && value.form === 'ludicrous')) &&
    (value.form === 'ludicrous' ? value.engine === 'ludicrous' && [30, 50, 100, 'unknown'].includes(value.tier) :
      ['tier', 'pi', 'claude', 'antigravity', 'autoresearch', 'unknown'].includes(value.engine) && ['fast', 'mid', 'high', 'max', 'unknown'].includes(value.tier)) &&
    ['home', 'project', 'unknown'].includes(value.folder) &&
    ['local', 'named', 'unknown'].includes(value.machine) && ['local', 'named', 'unknown'].includes(value.subagents) &&
    ['present', 'absent', 'unknown'].includes(value.workspace) && ['project', 'empty', 'none', 'unknown'].includes(value.source) &&
    value.admission === 'not observed';
}

function launch(value) {
  const engine = own(value, 'engine');
  const cwd = own(value, 'cwd');
  return {
    engine: engine === null ? null : member(own(engine, 'kind'), ['tier', 'pi', 'claude', 'antigravity']),
    ...(own(engine, 'kind') === 'tier' && { tier: member(own(engine, 'tier'), ['fast', 'mid', 'high', 'max']) }),
    hasFolder: cwd === null ? false : cwd === '~' || path(cwd) ? true : 'unknown',
  };
}

function destination(value) {
  if (value === null) return 'local';
  if (matches(own(value, 'name'), /^[a-z0-9][a-z0-9-]{0,31}$/) &&
      matches(own(value, 'workerId'), /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/) &&
      matches(own(value, 'pairedAt'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) &&
      matches(own(value, 'pairingId'), /^[0-9a-f]{64}$/)) return 'named';
  return 'unknown';
}

function compute(row) {
  const project = own(row, 'project');
  const form = member(own(row, 'form'), ['chat', 'ludicrous']);
  const scope = form === 'unknown' ? 'unknown' : path(project) ? 'named' : project === null && form === 'chat' ? 'local' : 'unknown';
  const workspace = own(row, 'workspace');
  const workspaceValid = matches(own(workspace, 'name'), /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/) && scope !== 'unknown' &&
    own(workspace, 'source') === (scope === 'named' ? 'project' : 'empty');
  const testing = own(workspace, 'testing');
  const source = own(row, 'projectSource');
  return {
    form, scope,
    machine: destination(own(row, 'machine')),
    subagents: destination(own(row, 'subagents')),
    workspace: workspaceValid ? 'saved' : workspace === undefined ? 'unset' : 'unknown',
    ...(workspaceValid && {
      source: own(workspace, 'source'),
      testing: typeof testing === 'boolean' ? testing : 'unknown',
      hasProjectSource: source === undefined ? 'unset' : path(source) ? true : 'unknown',
    }),
  };
}

/** Pure summary of the supplied saved values; does not evaluate effective settings or select a destination. */
export function projectLaunchDefault(key, values) {
  if (key !== 'newHobkin' && key !== 'lastCompute') return undefined;
  const base = { key, supported: true, writable: false, source: 'launch-default', reason: PREFERENCE_UNSUPPORTED[key], effective: { status: 'not observed' } };
  if (values === null || record(values) && !Object.hasOwn(values, key)) return { ...base, status: 'unset' };
  const value = own(values, key);
  if (key === 'newHobkin') return record(value) ? { ...base, status: 'saved', summary: launch(value) } : { ...base, status: 'invalid' };
  if (!Array.isArray(value)) return { ...base, status: 'invalid' };
  return { ...base, status: 'saved', summary: { rows: value.slice(0, maxRows).map(compute), truncated: value.length > maxRows } };
}
