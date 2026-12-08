// Read-only, allowlisted projections of shared/protocol/proofs.ts. Never expose the raw saved record.
const VIEWS = ['summary', 'trace', 'graph', 'math'];
const LIST_LIMIT = 100;
const TEXT_LIMIT = 512;
const VALUE_DEPTH = 8;
const ENTRY_BUDGET = 2000;
const TEXT_BUDGET = 32000;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const length = value => Array.isArray(value) ? value.length : null;
const bool = value => typeof value === 'boolean' ? value : null;
const choice = (value, choices) => choices.includes(value) ? value : null;
const number = value => Number.isFinite(value) ? value : null;

/** Project one stored record. Missing data stays null, not a made-up zero or empty result.
 * `truncated` marks any omitted detail due to a display bound; summary counts always describe the saved data.
 */
export function projectProofRecord(record, view = 'summary') {
  if (!VIEWS.includes(view)) throw Error('Unknown proof view. Choose summary, trace, graph, or math.');
  const result = record.status === 'saved' ? object(record.result) : null;
  let truncated = false;
  let entries = ENTRY_BUDGET;
  let characters = TEXT_BUDGET;

  function text(value) {
    if (typeof value !== 'string') return null;
    const limit = Math.min(TEXT_LIMIT, characters);
    if (value.length > limit) truncated = true;
    // Control characters, bidi overrides and other format controls must not operate the terminal.
    const safe = value.slice(0, limit).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
    characters -= safe.length;
    return safe;
  }

  function list(values, project) {
    if (!Array.isArray(values)) return null;
    const projected = [];
    for (let i = 0; i < values.length; i++) {
      if (i >= LIST_LIMIT || entries <= 0 || characters <= 0) {
        truncated = true;
        break;
      }
      entries--;
      projected.push(project(values[i]));
    }
    return projected;
  }

  function value(raw, depth = 0) {
    if (!object(raw)) return null;
    if (depth >= VALUE_DEPTH) {
      truncated = true;
      return null;
    }
    const kind = raw.kind;
    if (['string', 'number', 'boolean', 'model', 'raw'].includes(kind)) return { kind, text: text(raw.text) };
    if (['set', 'sequence'].includes(kind)) return { kind, items: list(raw.items, item => value(item, depth + 1)) };
    if (['function', 'record'].includes(kind)) return {
      kind,
      pairs: list(raw.pairs, pair => object(pair) ? { key: text(pair.key), value: value(pair.value, depth + 1) } : null),
    };
    return null;
  }

  const vars = raw => list(raw, variable => object(variable) ? {
    name: text(variable.name), value: value(variable.value),
  } : null);
  const graph = object(result?.graph);
  const proof = object(result?.proof);
  const stats = object(result?.stats);
  const spec = typeof result?.spec === 'string'
    ? result.spec.slice(Math.max(result.spec.lastIndexOf('/'), result.spec.lastIndexOf('\\')) + 1) : null;
  const projection = {
    id: text(record.id),
    status: choice(record.status, ['saved', 'unfinished', 'unavailable']),
    project: text(result?.project),
    item: text(result?.item),
    spec: text(spec),
    outcome: choice(result?.outcome, ['checking', 'holds', 'broken', 'error', 'stopped']),
    counts: bool(result?.counts),
    stats: stats ? { generated: count(stats.generated), distinct: count(stats.distinct), queue: count(stats.queue), depth: count(stats.depth) } : null,
    traceLength: count(result?.traceLength) ?? length(result?.trace),
    graphNodes: length(graph?.nodes),
    graphEdges: length(graph?.edges),
    graphTotal: count(graph?.total),
    definitionCount: length(result?.definitions),
    obligationCount: length(proof?.obligations),
  };

  switch (view) {
    case 'trace':
      projection.trace = list(result?.trace, state => object(state) ? {
        n: count(state.n), action: text(state.action), vars: vars(state.vars),
      } : null);
      break;
    case 'graph':
      projection.graph = graph ? {
        nodes: list(graph.nodes, node => object(node) ? { id: text(node.id), initial: bool(node.initial), vars: vars(node.vars) } : null),
        edges: list(graph.edges, edge => object(edge) ? { from: text(edge.from), to: text(edge.to), action: text(edge.action) } : null),
        total: count(graph.total),
      } : null;
      break;
    case 'math': {
      const definitions = list(result?.definitions, definition => object(definition) ? {
        name: text(definition.name), line: count(definition.line), lines: list(definition.lines, text), words: text(definition.words),
      } : null);
      const obligations = list(proof?.obligations, obligation => object(obligation) ? {
        id: text(obligation.id), label: text(obligation.label), depth: count(obligation.depth),
        status: choice(obligation.status, ['proved', 'failed', 'omitted', 'missing', 'pending']),
        backend: text(obligation.backend), seconds: number(obligation.seconds),
        goal: text(obligation.goal), known: list(obligation.known, text),
      } : null);
      projection.math = definitions === null && proof === null ? null : {
        definitions,
        proof: proof ? { strict: bool(proof.strict), proved: bool(proof.proved), exitCode: number(proof.exitCode), obligations } : null,
      };
      break;
    }
  }
  projection.truncated = truncated;
  return projection;
}
