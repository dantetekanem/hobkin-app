import { readProofRecord } from './inspect-store.mjs';
import { projectProofRecord } from './inspect-views.mjs';

export const GRAPH_USAGE = 'hobkin proof trace RUN [--step N]\n       hobkin proof states RUN [--search TEXT]';
const safe = value => String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
const present = value => typeof value === 'string' && value.length > 0 && !value.startsWith('-');

export function parseGraphArgs(command, args) {
  const flag = command === 'trace' ? '--step' : command === 'states' ? '--search' : null;
  if (!flag || !present(args[0]) || ![1, 3].includes(args.length) || (args.length === 3 && (args[1] !== flag || !present(args[2])))) throw Error(GRAPH_USAGE);
  const value = args[2];
  if (command === 'trace' && value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)) throw Error(GRAPH_USAGE);
  return { id: args[0], ...(value === undefined ? {} : command === 'trace' ? { step: Number(value) } : { search: value }) };
}

function format(value) {
  if (value == null) return '(unavailable)';
  if (value.kind === 'string') { const text = safe(value.text); return text.startsWith('"') && text.endsWith('"') ? text : `"${text}"`; }
  if (value.kind === 'boolean') return safe(value.text).toUpperCase();
  if (value.kind === 'set') return `{${(value.items ?? []).map(format).join(', ')}}`;
  if (value.kind === 'sequence') return `⟨${(value.items ?? []).map(format).join(', ')}⟩`;
  if (['record', 'function'].includes(value.kind)) return `[${(value.pairs ?? []).filter(Boolean).map(pair => `${pair.key} ↦ ${format(pair.value)}`).join(', ')}]`;
  return safe(value.text);
}
const vars = state => new Map((state?.vars ?? []).filter(Boolean).map(variable => [variable.name, format(variable.value)]));
const readings = state => [...vars(state)].map(([name, value]) => `${name} = ${value}`).join('; ');
const normalize = x => x.trim().replace(/^"(.*)"$/, '$1').replaceAll('|->', '↦').replaceAll('<<', '⟨').replaceAll('>>', '⟩').replace(/\s+/g, ' ').replace(/\s*([,:↦{}[\]⟨⟩])\s*/g, '$1').replace(/^(true|false)$/i, value => value.toUpperCase());
const query = text => {
  const parsed = /^\s*([A-Za-z_]\w*)\s*(?:\[\s*(.+?)\s*\]|\.\s*([A-Za-z_]\w*))?\s*(=|≠|\/=|#)\s*(.*?)\s*$/s.exec(text);
  if (!parsed || !parsed[5]) throw Error('Write the state search as variable = value (or variable[key] = value).');
  const [, variable, bracket, dot, operator, sought] = parsed;
  const key = bracket ?? dot;
  const wantedKey = key != null ? normalize(key) : null;
  const wantedValue = normalize(sought);
  const equal = operator === '=';
  return state => {
    let value = state.vars?.find(entry => entry?.name === variable)?.value;
    if (wantedKey != null) value = value?.pairs?.find(pair => pair && normalize(pair.key) === wantedKey)?.value;
    return value != null && (normalize(format(value)) === wantedValue) === equal;
  };
};

/** Every emitted value comes from the bounded saved-result projection; never run the checker. */
export async function runGraphCommand(home, command, args, output) {
  const options = parseGraphArgs(command, args);
  const record = await readProofRecord(home, options.id);
  const graph = command === 'states' ? projectProofRecord(record, 'graph') : null;
  const dumped = Boolean(graph?.graph?.nodes?.length);
  const trace = command === 'trace' || (record.status === 'saved' && !dumped) ? projectProofRecord(record, 'trace') : null;
  const header = trace ?? graph;
  const model = typeof record.result?.model === 'string' ? ` · ${safe(record.result.model.slice(0, 512))}` : '';
  const lines = [`Run ${safe(options.id)} · ${safe(header.spec)} · ${safe(header.outcome ?? header.status)}${model}`];
  const finish = code => { output.write(`${lines.join('\n')}\n`); return code; };
  if (record.status !== 'saved') { lines.push('No complete saved result is available.'); return finish(1); }
  if (header.outcome === 'error' && typeof record.result.message === 'string') lines.push(`Saved run error: ${safe(record.result.message.slice(0, 512))}`);
  if (command === 'trace') {
    if (!trace.trace?.length) { lines.push('No saved counterexample trace to inspect.'); return finish(options.step === undefined ? 0 : 1); }
    const indices = options.step === undefined ? trace.trace.map((_, index) => index) : [options.step - 1];
    const raw = record.result.trace;
    let actionCodes = null;
    let defCodes = null;
    const codeFor = action => {
      if (action == null) return null;
      if (actionCodes === null && Array.isArray(record.result.actions)) {
        actionCodes = new Map();
        for (const entry of record.result.actions) {
          if (entry && !actionCodes.has(entry.name)) actionCodes.set(entry.name, entry.code);
        }
      }
      const fromAction = actionCodes?.get(action);
      if (fromAction != null) return fromAction;
      if (defCodes === null && Array.isArray(record.result.definitions)) {
        defCodes = new Map();
        for (const entry of record.result.definitions) {
          if (entry && !defCodes.has(entry.name)) defCodes.set(entry.name, entry.code);
        }
      }
      return defCodes?.get(action) ?? null;
    };
    for (const index of indices) {
      // For an exact jump, project only the requested state and its predecessor. A
      // distant saved state is not unavailable merely because a list is bounded.
      const one = options.step !== undefined && index < raw.length ? projectProofRecord({ ...record, result: { ...record.result, trace: raw.slice(index, index + 1) } }, 'trace') : null;
      const state = one ? one.trace?.[0] : trace.trace[index];
      if (!state) { lines.push(`Step ${index + 1} is unavailable in the saved trace.`); return finish(1); }
      lines.push(`Step ${index + 1} of ${trace.traceLength ?? trace.trace.length}: ${state.action}`);
      const action = typeof raw[index]?.action === 'string' ? raw[index].action.replace(/\(.*$/s, '').trim() : null;
      const source = raw[index]?.code ?? codeFor(action);
      if (typeof source === 'string') lines.push(`  Source: ${safe(source.slice(0, 512))}`);
      const previous = options.step !== undefined && index > 0 ? projectProofRecord({ ...record, result: { ...record.result, trace: raw.slice(index - 1, index) } }, 'trace').trace?.[0] : trace.trace[index - 1];
      const prior = vars(previous);
      for (const [name, value] of vars(state)) lines.push(`  ${name} = ${value}${prior.has(name) && prior.get(name) !== value ? ` (was ${prior.get(name)})` : ''}`);
      if (trace.outcome === 'broken' && index === trace.traceLength - 1) lines.push(`  Verdict: counterexample ends here${typeof record.result.broken === 'string' ? `; ${safe(record.result.broken.slice(0, 512))} broke` : ''}.`);
      if (one?.truncated) lines.push('Selected state details truncated by the inspection limit.');
    }
    if (options.step === undefined && trace.truncated) lines.push('Saved trace details truncated by the inspection limit.');
    return finish(0);
  }
  const rows = dumped ? graph.graph.nodes.filter(Boolean).map(state => ({ ...state, address: `${options.id}/${state.id}` })) : (trace.trace ?? []).filter(Boolean).map(state => ({ ...state, address: `${options.id}/trace:${state.n}` }));
  const total = graph.graphTotal ?? graph.stats?.distinct;
  const saved = dumped ? graph.graphNodes : trace.trace?.length ?? 0;
  lines.push(`${rows.length} inspectable ${dumped ? 'saved graph states' : 'saved trace entries (graph unavailable)'}${total == null ? '' : `; ${total} distinct states reported`}.`);
  if (!dumped && typeof record.result.graphNote === 'string') lines.push(safe(record.result.graphNote.slice(0, 512)));
  if (dumped && total != null && saved < total) lines.push('Saved graph is partial; unsaved states cannot be searched.');
  const truncated = dumped ? graph.truncated : trace.truncated;
  if (truncated) lines.push('Saved details truncated by the inspection limit; search covers only the inspectable subset.');
  const predicate = options.search === undefined ? null : query(options.search);
  if (!rows.length) { lines.push('No saved states to inspect.'); return finish(0); }
  const selected = predicate ? rows.filter(predicate) : rows;
  if (options.search !== undefined) lines.push(`${selected.length} matching ${truncated ? 'inspectable' : 'saved'} ${dumped ? 'states' : 'trace entries'}.`);
  for (const state of selected) lines.push(`${safe(state.address)}${state.initial ? ' (initial)' : ''}: ${readings(state)}`);
  return finish(0);
}
