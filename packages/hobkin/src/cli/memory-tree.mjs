import { memoryActivation, MEMORY_KINDS, readMemories } from './memories.mjs';
import { readMemoryUse } from './memory-use.mjs';
import { readRoutineMemoryBundle } from './routine-memory.mjs';
import { loadSchedules } from './schedules.mjs';

/**
 * Unified Hot Memory Tree across user memories and stratified routine experience (`checks/<id>/{cursor,hot,warm,dream}`).
 *
 * Gives every Hobkin agent (main chat, durable Hobkins, routines, Work runs, and CLI sessions) one simple, bounded
 * map of what is hot/recent across domains and routines, plus lazy drill-down via `hobkin_recall` or `hobkin memory`.
 *
 * Privacy boundary:
 * - `private: false` strictly excludes `memories/private/` AND private-category routines (`finances`, `health`).
 * - `private: true` (main chat and durable Hobkins only) includes both, marking private entries explicitly.
 */

const PRIVATE_CATEGORIES = new Set(['finances', 'health']);
const DAY_MS = 86400000;
const HOT_MEMORY_DAYS = 7;
const HOT_ROUTINE_DAYS = 7;
const DEFAULT_TREE_BYTES = 1500;
const MAX_HEADLINE = 140;

const KIND_LABELS = Object.freeze({
  user: 'About the user',
  preference: 'Preferences',
  date: 'Dates',
  decision: 'Decisions',
  project: 'Projects',
  pointer: 'Pointers',
});

const cleanLine = (text, limit = MAX_HEADLINE) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
};

const bytes = text => Buffer.byteLength(String(text ?? ''), 'utf8');

function newestAt(memory) {
  return memory.changed?.at ?? memory.added?.at ?? '';
}

function routineLastAt(bundle) {
  const candidates = [
    bundle.cursor?.lastRunAt,
    bundle.hot?.at(-1)?.at,
    bundle.warm?.meta?.updatedAt,
    bundle.dream?.meta?.dreamtAt,
  ].filter(v => typeof v === 'string' && Number.isFinite(Date.parse(v)));
  if (!candidates.length) return '';
  return candidates.sort((a, b) => b.localeCompare(a))[0];
}

function routineHeadline(bundle) {
  const source = bundle.warm?.text || bundle.dream?.text || bundle.hot?.at(-1)?.summary || bundle.cursor?.lastSummary || '';
  const firstSentence = source.split(/(?<=[.!?])\s+/)[0] ?? source;
  return cleanLine(firstSentence, MAX_HEADLINE);
}

function loadRoutineNodes(root, { includePrivate = false, now = Date.now() } = {}) {
  let schedules = [];
  try {
    schedules = loadSchedules(root).schedules ?? [];
  } catch {
    return [];
  }
  const nodes = [];
  for (const schedule of schedules) {
    const category = String(schedule.category ?? 'general').trim().toLowerCase() || 'general';
    const isPrivate = PRIVATE_CATEGORIES.has(category);
    if (isPrivate && !includePrivate) continue;
    const bundle = readRoutineMemoryBundle(root, schedule, now);
    const hasDream = Boolean(bundle.dream?.text);
    const hasWarm = Boolean(bundle.warm?.text);
    const hotCount = bundle.hot?.length ?? 0;
    const hasCursor = Boolean(bundle.cursor?.lastRunAt);
    if (!hasDream && !hasWarm && !hotCount && !hasCursor) continue;
    nodes.push({
      id: schedule.id,
      title: schedule.title ?? schedule.id,
      category,
      cadence: schedule.cadence ?? 'daily',
      enabled: schedule.enabled !== false,
      private: isPrivate,
      hasDream,
      hasWarm,
      hotCount,
      lastAt: routineLastAt(bundle),
      headline: routineHeadline(bundle),
      bundle,
    });
  }
  return nodes.sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.id.localeCompare(b.id));
}

function buildRoutineTree(root, { includePrivate = false, now = Date.now() } = {}) {
  const routines = loadRoutineNodes(root, { includePrivate, now });
  const hotRoutineCutoff = now - HOT_ROUTINE_DAYS * DAY_MS;
  const hotRoutines = [];
  const routineBranches = {};
  for (const node of routines) {
    if (hotRoutines.length < 8 && (node.hotCount > 0 || (node.lastAt && Date.parse(node.lastAt) >= hotRoutineCutoff) || node.hasDream)) {
      const { bundle: _b, ...rest } = node;
      hotRoutines.push(rest);
    }
    if (!routineBranches[node.category]) routineBranches[node.category] = [];
    routineBranches[node.category].push({
      id: node.id,
      title: node.title,
      private: node.private,
      hasDream: node.hasDream,
      hasWarm: node.hasWarm,
      hotCount: node.hotCount,
      lastAt: node.lastAt,
      headline: node.headline,
    });
  }
  return { hotRoutines, routineBranches, totalRoutines: routines.length };
}

function groupMemoryBranches(memories) {
  const byKind = new Map();
  for (const memory of memories) {
    let list = byKind.get(memory.kind);
    if (!list) {
      list = [];
      byKind.set(memory.kind, list);
    }
    list.push(memory);
  }
  const memoryBranches = {};
  for (const kind of MEMORY_KINDS) {
    const items = byKind.get(kind);
    if (items?.length) {
      memoryBranches[kind] = {
        label: KIND_LABELS[kind] ?? kind,
        count: items.length,
        names: items.slice(0, 8).map(m => m.name),
      };
    }
  }
  return memoryBranches;
}

/** Builds the live structured Hot Memory Tree (hot now + memory branches + routine category branches). */
export function buildMemoryTree(root, { private: includePrivate = false, now = Date.now() } = {}) {
  let memories = [];
  try {
    memories = readMemories(root, { private: includePrivate, now }).memories.filter(m => !m.past && !m.superseded);
  } catch {
    memories = [];
  }
  const useByName = new Map();
  try {
    for (const entry of readMemoryUse(root, { days: 30, now })) {
      if (entry.recalls > 0) useByName.set(entry.name, entry);
    }
  } catch {
    // Missing usage telemetry never blocks tree building.
  }

  const hotMemoryCutoff = now - HOT_MEMORY_DAYS * DAY_MS;
  const hotMemories = memories
    .map(memory => {
      const activation = memoryActivation(memory, useByName, now);
      const changedMs = Date.parse(newestAt(memory));
      const recent = Number.isFinite(changedMs) && changedMs >= hotMemoryCutoff;
      const heat = activation + (recent ? 1.5 : 0);
      return { memory, activation, recent, heat };
    })
    .filter(item => item.heat > 0)
    .sort((a, b) => b.heat - a.heat || newestAt(b.memory).localeCompare(newestAt(a.memory)))
    .slice(0, 8)
    .map(({ memory, activation, recent }) => ({
      name: memory.name,
      kind: memory.kind,
      description: memory.description,
      private: Boolean(memory.private),
      recalls: useByName.get(memory.name)?.recalls ?? 0,
      recent,
      activation: Number(activation.toFixed(2)),
    }));

  const { hotRoutines, routineBranches, totalRoutines } = buildRoutineTree(root, { includePrivate, now });
  const memoryBranches = groupMemoryBranches(memories);

  return {
    hotNow: {
      memories: hotMemories,
      routines: hotRoutines,
    },
    memoryBranches,
    routineBranches,
    totalMemories: memories.length,
    totalRoutines,
  };
}

/**
 * Compact prompt section listing hot routines and navigable category branches.
 * Returns `''` when no compiled routine experience exists yet so homes without Dreaming incur zero prompt overhead.
 */
export function formatMemoryTreeSummary(root, {
  private: includePrivate = false,
  maxBytes = DEFAULT_TREE_BYTES,
  now = Date.now(),
  recall = 'hobkin_recall',
} = {}) {
  const { hotRoutines, routineBranches, totalRoutines } = buildRoutineTree(root, { includePrivate, now });
  if (totalRoutines === 0) return '';

  const drillHint = recall === 'hobkin memory'
    ? 'Drill down with `hobkin memory hot`, `hobkin memory tree <branch>`, or `hobkin memory routine <id>`.'
    : recall === 'hobkin_recall' || recall === 'run'
      ? 'Drill down with `hobkin_recall` using `hot: true`, `branch: "<category>"`, or `routine: "<id>"`.'
      : '';

  const lines = ['## Hot memory & routine tree'];
  if (hotRoutines.length) {
    const top = hotRoutines
      .slice(0, 6)
      .map(r => `${r.id} (${r.category}${r.private ? ', private' : ''})`)
      .join(', ');
    lines.push(`Hot routines: ${top}`);
  }
  const branchNames = Object.keys(routineBranches).sort((a, b) => a.localeCompare(b));
  if (branchNames.length) {
    lines.push('Routine branches:');
    for (const branch of branchNames) {
      const ids = routineBranches[branch].map(r => r.id).join(', ');
      const candidate = `- ${branch} (${routineBranches[branch].length}): ${ids}`;
      if (bytes([...lines, candidate, drillHint].filter(Boolean).join('\n')) > maxBytes) break;
      lines.push(candidate);
    }
  }
  if (drillHint && bytes([...lines, drillHint].join('\n')) <= maxBytes) {
    lines.push(drillHint);
  }
  return lines.join('\n');
}

/** Formats the full Hot Now snapshot for `hobkin_recall({ hot: true })` / `hobkin memory hot`. */
export function formatHotNow(root, { private: includePrivate = false, now = Date.now() } = {}) {
  const tree = buildMemoryTree(root, { private: includePrivate, now });
  const sections = ['Hot memory & routine activity right now:'];

  if (tree.hotNow.memories.length) {
    sections.push('', '### Hot memories');
    for (const mem of tree.hotNow.memories) {
      const tags = [mem.kind, mem.recalls ? `${mem.recalls} recalls` : 'recent', mem.private ? 'private' : ''].filter(Boolean).join(', ');
      sections.push(`- ${mem.name} (${tags}): ${mem.description}`);
    }
  }

  if (tree.hotNow.routines.length) {
    sections.push('', '### Active routines');
    for (const routine of tree.hotNow.routines) {
      const tags = [routine.category, routine.hotCount ? `${routine.hotCount} hot` : '', routine.hasDream ? 'dreamt' : '', routine.private ? 'private' : ''].filter(Boolean).join(', ');
      sections.push(`- ${routine.id} (${tags}): ${routine.headline || routine.title}`);
    }
  }

  const branchList = [
    ...Object.keys(tree.routineBranches).sort(),
    ...Object.keys(tree.memoryBranches).filter(k => !tree.routineBranches[k]),
  ];
  if (branchList.length) {
    sections.push('', `Branches: ${branchList.join(', ')}`);
  }

  if (!tree.hotNow.memories.length && !tree.hotNow.routines.length) {
    return 'Nothing is marked hot yet. Run a routine or dream pass to populate routine experience.';
  }
  return sections.join('\n');
}

/** Formats a single branch (routine category and/or memory kind) or the full tree overview when `branch` is omitted. */
export function formatTreeBranch(root, branch, { private: includePrivate = false, now = Date.now() } = {}) {
  const target = typeof branch === 'string' ? branch.trim().toLowerCase() : '';

  if (!target) {
    let memories = [];
    try {
      memories = readMemories(root, { private: includePrivate, now }).memories.filter(m => !m.past && !m.superseded);
    } catch {
      memories = [];
    }
    const { routineBranches, totalRoutines } = buildRoutineTree(root, { includePrivate, now });
    const memoryBranches = groupMemoryBranches(memories);
    const lines = [`Memory & routine tree (${memories.length} memories, ${totalRoutines} routines with experience):`];
    const rBranches = Object.keys(routineBranches).sort();
    if (rBranches.length) {
      lines.push('', '### Routine branches');
      for (const name of rBranches) {
        const items = routineBranches[name];
        lines.push(`- ${name} (${items.length}): ${items.map(r => r.id).join(', ')}`);
      }
    }
    const mBranches = Object.keys(memoryBranches);
    if (mBranches.length) {
      lines.push('', '### Memory branches');
      for (const kind of mBranches) {
        const group = memoryBranches[kind];
        lines.push(`- ${kind} (${group.count}): ${group.names.join(', ')}${group.count > group.names.length ? '…' : ''}`);
      }
    }
    return lines.join('\n');
  }

  if (PRIVATE_CATEGORIES.has(target) && !includePrivate) {
    return `Branch "${target}" is private and not available in this run.`;
  }

  const { routineBranches } = buildRoutineTree(root, { includePrivate, now });
  const routines = routineBranches[target] ?? [];
  let activeMemories = [];
  try {
    activeMemories = readMemories(root, { private: includePrivate, now }).memories.filter(m => !m.past && !m.superseded);
  } catch {
    activeMemories = [];
  }
  const matchingMemories = MEMORY_KINDS.includes(target)
    ? activeMemories.filter(m => m.kind === target)
    : activeMemories.filter(m => `${m.name} ${m.description} ${m.text ?? ''}`.toLowerCase().includes(target));

  if (!routines.length && !matchingMemories.length) {
    const memoryBranches = groupMemoryBranches(activeMemories);
    const known = [...new Set([...Object.keys(routineBranches), ...Object.keys(memoryBranches)])].sort();
    return `No memories or routines found under branch "${target}". Available branches: ${known.join(', ') || 'none'}.`;
  }

  const lines = [`Branch "${target}":`];
  if (routines.length) {
    lines.push('', '### Routines');
    for (const r of routines) {
      lines.push(`- ${r.id} (${r.title}${r.private ? ', private' : ''}): ${r.headline || 'Compiled experience available.'}`);
    }
  }
  if (matchingMemories.length) {
    lines.push('', '### Memories');
    for (const m of matchingMemories.slice(0, 15)) {
      lines.push(`- ${m.name} (${m.kind}${m.private ? ', private' : ''}): ${m.description}`);
    }
  }
  return lines.join('\n');
}

/** Reads one routine's full stratified memory (dream compile, warm summary, recent hot episodes, cursor actions). */
export function formatRoutineMemory(root, routineId, { private: includePrivate = false, now = Date.now() } = {}) {
  const id = String(routineId ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id)) {
    return `Unknown routine id "${id}".`;
  }
  let schedule = null;
  try {
    schedule = (loadSchedules(root).schedules ?? []).find(s => s.id === id) ?? null;
  } catch {
    schedule = null;
  }
  if (!schedule && !includePrivate) {
    return `Unknown routine id "${id}".`;
  }
  const category = String(schedule?.category ?? 'general').trim().toLowerCase();
  if (PRIVATE_CATEGORIES.has(category) && !includePrivate) {
    return `Routine "${id}" is in private category "${category}" and is not available in this run.`;
  }

  const bundle = readRoutineMemoryBundle(root, schedule ?? id, now);
  if (!bundle.dream?.text && !bundle.warm?.text && !bundle.hot?.length && !bundle.cursor?.lastRunAt) {
    return `Routine "${id}" has no compiled or hot memory yet.`;
  }

  const lines = [`Routine ${id} (${schedule?.title ?? id} · ${category}${PRIVATE_CATEGORIES.has(category) ? ', private' : ''})`];
  if (bundle.dream?.text) {
    lines.push('', '### Dreamt experience', bundle.dream.text);
  }
  if (bundle.warm?.text) {
    lines.push('', '### Warm rolling memory', bundle.warm.text);
  }
  if (bundle.hot?.length) {
    lines.push('', '### Hot recent runs');
    for (const ep of bundle.hot.slice(-5)) {
      lines.push(`- ${ep.at.slice(0, 16)} (${ep.quiet ? 'quiet' : ep.status}): ${ep.summary}`);
    }
  }
  if (bundle.cursor?.recentActions?.length) {
    lines.push('', '### Recent user decisions');
    for (const act of bundle.cursor.recentActions.slice(0, 4)) {
      lines.push(`- ${act.at.slice(0, 10)}: ${act.question} → ${act.answer}`);
    }
  }
  return lines.join('\n');
}

/** Searches compiled routine experience (`dream.md`, `warm.md`, title, id) matching all query words. */
export function searchRoutineMemories(root, words, { private: includePrivate = false, limit = 3, now = Date.now() } = {}) {
  const terms = String(words ?? '').toLowerCase().split(/\s+/).map(t => t.trim()).filter(Boolean);
  if (!terms.length) return [];
  const nodes = loadRoutineNodes(root, { includePrivate, now });
  const matches = [];
  for (const node of nodes) {
    const idAndTitle = `${node.id} ${node.title} ${node.category}`.toLowerCase();
    const dreamText = (node.bundle.dream?.text ?? '').toLowerCase();
    const warmText = (node.bundle.warm?.text ?? '').toLowerCase();
    let score = 0;
    let allFound = true;
    for (const term of terms) {
      const weight = idAndTitle.includes(term) ? 3 : dreamText.includes(term) ? 2 : warmText.includes(term) ? 1 : 0;
      if (!weight) { allFound = false; break; }
      score += weight;
    }
    if (allFound && score > 0) {
      matches.push({ node, score });
    }
  }
  return matches
    .sort((a, b) => b.score - a.score || b.node.lastAt.localeCompare(a.node.lastAt))
    .slice(0, limit)
    .map(({ node }) => {
      const snippet = cleanLine(node.bundle.dream?.text || node.bundle.warm?.text || node.headline, 260);
      return `[routine:${node.id}] (${node.title}, ${node.category}${node.private ? ', private' : ''}): ${snippet}`;
    });
}
