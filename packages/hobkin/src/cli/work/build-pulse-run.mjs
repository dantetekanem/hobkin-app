/**
 * A build run's pulse, kept beside the run (097-build-pulse). Before a do run starts the director writes one record for
 * it in `work/<project>/pulse/<run>.json`: the arm, the item, and what does not change while it runs. The observer
 * (`build-pulse-extension.mjs`) hands each tool result here. This reads what the call did (`build-facts.mjs`), gives
 * it to the rules (`build-pulse.mjs`), keeps the state, the card and the measures in the same record, writes each check
 * the run made to the evidence ledger with the tree it ran on (098-check-evidence), and gives back the words to add to
 * the result. The words are `prompts/build/signals.md`.
 *
 * Both arms are observed and measured the same. Only the arm that speaks is given words. Nothing here stops a call:
 * what cannot be read is left alone.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { atomicJson } from '../config.mjs';
import { SECRET_SHAPES } from '../feedback/draft.mjs';
import { checkOutcome, commandFacts, fileKind, languageLabel, modelsIndex, skillRead, versionsFor } from './build-facts.mjs';
import { cardOf, measuresOf, observe, startPulse } from './build-pulse.mjs';
import { commitOf, recordEvidence, workingTree } from './evidence.mjs';
import { paths } from './store.mjs';

const SAID_BY = '[hobkin pulse] ';
const RUN_NAME = /^[A-Za-z0-9][\w-]*$/;
const CARD_SLOTS = ['seen', 'tested', 'proved', 'felt', 'understood'];
const CHECKS = ['test', 'typecheck', 'lint'];
// Tools that only read, which the pulse has nothing to learn from.
const ONLY_READS = new Set(['grep', 'find', 'ls']);
const GIT_TIMEOUT_MS = 10000;
const MOST_TEXT_BYTES = 512 * 1024;
const MOST_MODELS = 400;
const MOST_OTHERS = 30;
const MOST_OTHER_FILES = 300;
const MOST_VALUE = 300;

/** Where a run's pulse record is kept. A run is named by its id, which is one plain word. */
export function pulseFile(root, slug, run) {
  if (typeof run !== 'string' || !RUN_NAME.test(run)) throw Error('A pulse record is named for its run.');
  return join(paths(root, slug).directory, 'pulse', `${run}.json`);
}

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && value.version === 1
  && [value.home, value.slug, value.run].every(field => typeof field === 'string' && field);

/** Writes a run's record whole and gives it back. */
export function writePulseRecord(file, record) {
  if (!isRecord(record)) throw Error('A pulse record needs its version, its home, its project and its run.');
  atomicJson(file, record);
  return record;
}

/** A run's record, or null when it is not there, does not parse or is not one this version reads. */
export function readPulseRecord(file) {
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    return isRecord(record) ? record : null;
  } catch {
    return null;
  }
}

function namesIn(folder) {
  try {
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
}

/** Every readable record of a home, the earliest run first: of one project (`slug`), and of runs started at or after `since`. */
export function pulseRecords(root, { slug, since } = {}) {
  const from = since === undefined || since === null ? null : since instanceof Date ? since.getTime() : typeof since === 'string' ? Date.parse(since) : Number(since);
  const records = [];
  for (const project of slug ? [slug] : namesIn(join(root, 'work'))) {
    const folder = join(paths(root, project).directory, 'pulse');
    for (const name of namesIn(folder)) {
      if (!name.endsWith('.json')) continue;
      const record = readPulseRecord(join(folder, name));
      if (record && !(from !== null && Date.parse(record.startedAt) < from)) records.push(record);
    }
  }
  return records.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)) || a.run.localeCompare(b.run));
}

let templates = null;

/** The words of each line, by its name: the sections of `prompts/build/signals.md`, each as one paragraph. */
export function signalTemplates() {
  if (templates) return templates;
  const sections = {};
  let name = null;
  for (const line of readFileSync(new URL('../../prompts/build/signals.md', import.meta.url), 'utf8').split('\n')) {
    const heading = /^##\s+(\S+)\s*$/.exec(line);
    if (heading) {
      [, name] = heading;
      sections[name] = [];
    } else if (name) sections[name].push(line.trim());
  }
  templates = Object.freeze(Object.fromEntries(Object.entries(sections).map(([key, lines]) => [key, lines.filter(Boolean).join(' ')])));
  return templates;
}

// What a line is filled with is one line of plain words, and can never read as a line of hobkin's own.
const plain = value => String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\[\s*hobkin pulse\s*\]/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, MOST_VALUE);

function wordOf(value) {
  if (Array.isArray(value)) return value.map(wordOf).filter(Boolean).join(', ');
  return typeof value === 'string' || typeof value === 'number' ? plain(value) : '';
}

/**
 * A section's words with each `{name}` filled, or null when the section is not there or a word cannot be filled. A word
 * is what was seen (`values`), made plain, or else one of hobkin's own commands, as it is.
 */
function fill(sections, name, values, commands = {}) {
  const template = Object.hasOwn(sections, name) ? sections[name] : null;
  if (typeof template !== 'string' || !template) return null;
  let whole = true;
  const text = template.replace(/\{([A-Za-z]\w*)\}/g, (_, word) => {
    const said = Object.hasOwn(values, word) ? wordOf(values[word]) : Object.hasOwn(commands, word) ? commands[word] : '';
    if (!said) whole = false;
    return said;
  });
  return whole ? text : null;
}

/** The card as one block: its first line, a line for each of the five, the skills read when there were any, and its last. */
function cardText(card, commands, sections) {
  const first = fill(sections, 'card', {}, commands);
  if (!first || !card || typeof card !== 'object') return null;
  const lines = [first];
  for (const slot of CARD_SLOTS) {
    const held = card[slot];
    if (!held || typeof held !== 'object') continue;
    const name = `card.${slot}.${held.filled === true ? 'filled' : held.why}`;
    const line = fill(sections, name, held, commands) ?? fill(sections, `${name}.bare`, held, commands);
    if (line) lines.push(`- ${line}`);
  }
  const skills = fill(sections, 'card.skills', { skills: card.understood?.skills });
  if (skills) lines.push(`- ${skills}`);
  const last = fill(sections, 'card.close', {}, commands);
  if (last) lines.push(last);
  return lines.join('\n');
}

/**
 * The lines the rules gave, as the words to add to a tool's result: each begins with `[hobkin pulse]`. A line whose
 * section is missing, or with a word that cannot be filled, is left out. `record.commands` fills `{evidence}` and
 * `{howto}`.
 */
export function renderLines(lines, record, sections = signalTemplates()) {
  const given = record?.commands && typeof record.commands === 'object' ? record.commands : {};
  const commands = Object.fromEntries(['evidence', 'howto'].filter(name => typeof given[name] === 'string' && given[name].trim()).map(name => [name, given[name].trim()]));
  const rendered = [];
  for (const line of lines ?? []) {
    const values = line?.values && typeof line.values === 'object' ? line.values : {};
    const text = line?.signal === 'card' ? cardText(values.card, commands, sections) : fill(sections, String(line?.signal), values, commands);
    if (text) rendered.push(`${SAID_BY}${text}`);
  }
  return rendered;
}

// A net, not a proof: the value of anything named like a secret, however it is given, then the shapes hobkin already knows.
const NAMED_SECRET = '[\\w.-]*(?:token|secret|passw(?:or)?d|pwd|api[_-]?key|auth(?:orization)?(?![a-z])|bearer|credential|private[_-]?key)[\\w.-]*';
const SECRET_VALUE = '(?:"[^"]*"|\'[^\']*\'|[^\\s\'"]+)';
const SECRET_NETS = [
  [new RegExp(`(${NAMED_SECRET}["']?\\s*[=:]\\s*)(?:(?:bearer|basic)\\s+)?${SECRET_VALUE}`, 'gi'), '$1[removed]'],
  [new RegExp(`(-{1,2}${NAMED_SECRET}\\s+)(?!-)${SECRET_VALUE}`, 'gi'), '$1[removed]'],
  [/\b((?:bearer|basic)\s+)[A-Za-z0-9+/_=.-]{8,}/gi, '$1[removed]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]*@/gi, '$1[removed]@'],
];

/** A command as it is kept in the card and the ledger, with what looks like a secret taken out. */
function withoutSecrets(command) {
  let text = String(command);
  for (const [net, kept] of SECRET_NETS) text = text.replace(net, kept);
  for (const shape of SECRET_SHAPES) text = text.replace(shape, '[removed]');
  return text;
}

function gitText(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_TIMEOUT_MS }).trim();
  } catch {
    return null;
  }
}

function textOf(file) {
  try {
    return statSync(file).size <= MOST_TEXT_BYTES ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

const isFile = file => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** A path made real as far as it exists, so a file not written yet is placed where it will be. */
function realOf(path) {
  const rest = [];
  for (let at = path; ;) {
    try {
      return join(realpathSync(at), ...rest);
    } catch {
      const up = dirname(at);
      if (up === at) return path;
      rest.unshift(basename(at));
      at = up;
    }
  }
}

/** A path a tool was given, from the repository's top with `/` between its parts, or null for one outside it. */
function inRepository(top, cwd, path) {
  if (typeof path !== 'string' || !path || path.includes('\0')) return null;
  const from = path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
  const within = relative(top, realOf(resolve(cwd, from)));
  if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) return null;
  return within.split(sep).join('/');
}

const linesIn = text => (typeof text === 'string' && text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);

/** The lines an edit added and took away: from its patch, or else from the texts it swapped. */
function editSize(input, details) {
  if (typeof details?.patch === 'string' && details.patch) {
    const body = details.patch.split('\n').filter(line => !line.startsWith('+++') && !line.startsWith('---'));
    return { added: body.filter(line => line.startsWith('+')).length, removed: body.filter(line => line.startsWith('-')).length };
  }
  const edits = Array.isArray(input.edits) ? input.edits : [];
  return { added: edits.reduce((sum, each) => sum + linesIn(each?.newText), 0), removed: edits.reduce((sum, each) => sum + linesIn(each?.oldText), 0) };
}

/** Whether a model check said the model holds and that its run counts, in the one line of JSON `hobkin proof check` prints. */
function countsIn(output) {
  return output.split('\n').some(line => {
    if (!line.trimStart().startsWith('{')) return false;
    try {
      const said = JSON.parse(line);
      return said?.outcome === 'holds' && said?.counts === true;
    } catch {
      return false;
    }
  });
}

// A model is named from the repository's top however the command reached it.
const modelNamed = spec => (spec.includes('_specs/tla/') ? spec.slice(spec.lastIndexOf('_specs/tla/')) : spec);

/**
 * How one command of a line ended. Alone in its line, its exit code is the line's, unless its output was piped on. With
 * other commands the exit code is the last one's to run, so a check is read from what was printed, and when the line
 * held more than one check a failure cannot be placed on either. A command that is no check passed when the whole line
 * did, and is not told otherwise.
 */
function outcomeOf(fact, facts, exitCode, output) {
  const isCheck = CHECKS.includes(fact.kind);
  if (facts.length === 1) return isCheck ? checkOutcome({ exitCode, piped: fact.piped === true, output }) : exitCode === 0 ? 'passed' : 'failed';
  if (!isCheck) return exitCode === 0 ? 'passed' : null;
  const printed = checkOutcome({ exitCode: 0, piped: true, output });
  if (facts.filter(each => CHECKS.includes(each.kind)).length > 1) return exitCode === 0 && printed === 'passed' ? 'passed' : null;
  return printed;
}

/**
 * Opens a run's pulse on its record. `result(event, cwd)` takes one of Pi's `tool_result` events and the folder the run
 * works in, and gives the words to add to that result, or null. It never throws. Until the record can be read it does
 * nothing, and it goes on from the state the record holds, so a process started again for the same run says nothing
 * twice. `now` gives the time in milliseconds.
 */
export function openPulse(file, { now = Date.now } = {}) {
  let record = null;
  let state = null;
  let kept = '';
  const tops = new Map();
  const labels = new Map();
  let models = null;
  let machines = {};
  let others = null;

  const load = () => {
    if (record) return true;
    const read = readPulseRecord(file);
    if (!read) return false;
    const fresh = startPulse({ specOnBranch: read.specOnBranch === true });
    const held = read.state;
    const whole = held && typeof held === 'object' && Object.keys(fresh).every(key => key in held && typeof held[key] === typeof fresh[key]);
    record = read;
    state = whole ? held : fresh;
    kept = JSON.stringify(state);
    return true;
  };

  /** The repository the run's folder is in, by its real top folder, or null. */
  const topOf = cwd => {
    if (typeof cwd !== 'string' || !cwd) return null;
    if (tops.has(cwd)) return tops.get(cwd);
    const top = gitText(cwd, ['rev-parse', '--show-toplevel']);
    if (!top) return null;
    tops.set(cwd, realOf(top));
    return tops.get(cwd);
  };

  /** The default branch as a full name git cannot take for anything else, or null. */
  const defaultRef = top => {
    const name = typeof record.defaultBranch === 'string' ? record.defaultBranch : '';
    if (!/^[\w][\w./-]*$/.test(name)) return null;
    return [`refs/heads/${name}`, `refs/remotes/origin/${name}`].find(ref => gitText(top, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) ?? null;
  };

  /** Each code file to the models that name it, read from the repository's own models, and each machine's file no model names. */
  const readModels = top => {
    const specs = [];
    const walk = folder => {
      let entries = [];
      try {
        entries = readdirSync(folder, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (specs.length >= MOST_MODELS) return;
        const path = join(folder, entry.name);
        if (entry.isDirectory()) {
          if (!entry.name.startsWith('.') && entry.name !== 'states') walk(path);
        } else if (entry.isFile() && entry.name.endsWith('.tla') && !entry.name.includes('_TTrace_')) {
          const text = textOf(path);
          if (text !== null) specs.push({ path: relative(top, path).split(sep).join('/'), text });
        }
      }
    };
    walk(join(top, '_specs', 'tla'));
    models = modelsIndex(specs);
    machines = {};
    for (const machine of Array.isArray(record.machines) ? record.machines : []) {
      if (typeof machine?.name !== 'string' || !machine.name) continue;
      for (const path of Array.isArray(machine.files) ? machine.files : []) if (typeof path === 'string' && !models[path]) machines[path] ??= machine.name;
    }
  };

  /** Each file another unfinished item's branch changes, to that item, read once from the branches themselves. */
  const readOthers = top => {
    others = {};
    const base = defaultRef(top);
    if (!base) return;
    for (const other of (Array.isArray(record.inflight) ? record.inflight : []).slice(0, MOST_OTHERS)) {
      const branch = typeof other?.branch === 'string' ? other.branch : '';
      if (!/^[\w][\w./-]*$/.test(branch) || branch === record.branch || other.id === record.item?.id || typeof other.id !== 'string' || !other.id) continue;
      const ref = `refs/heads/${branch}`;
      const from = gitText(top, ['merge-base', base, ref]);
      const changed = from ? gitText(top, ['diff', '--name-only', '--no-renames', from, ref, '--']) : null;
      for (const path of (changed ?? '').split('\n').filter(Boolean).slice(0, MOST_OTHER_FILES)) others[path] ??= { id: other.id, title: typeof other.title === 'string' ? other.title : '' };
    }
  };

  /** A language as the project's own files name it, read once for each language in each folder. */
  const labelIn = top => (path, language) => {
    const key = `${top}\0${language}\0${dirname(path)}`;
    if (!labels.has(key)) labels.set(key, languageLabel(language, versionsFor(path, named => textOf(join(top, named)))));
    return labels.get(key);
  };

  /** What the rules are told that does not change with the call. What is read from the repository is read when code is first edited. */
  const contextFor = (top, step) => {
    if (step.type === 'edit' && fileKind(step.path) === 'code') {
      if (!models) readModels(top);
      if (!others) readOthers(top);
    }
    return {
      speaks: record.speaks === true,
      specs: record.specs === true,
      hosted: record.hosted === true,
      skills: Array.isArray(record.skills) ? record.skills.filter(name => typeof name === 'string') : [],
      models: models ?? {},
      machines,
      others: others ?? {},
      label: labelIn(top),
    };
  };

  /** The lines the branch changes in its code, against where it left the default branch. */
  const changedIn = top => {
    const base = defaultRef(top);
    const from = base ? gitText(top, ['merge-base', base, 'HEAD']) : null;
    const rows = from ? gitText(top, ['diff', '--numstat', '--no-renames', from, 'HEAD', '--']) : null;
    if (rows === null) return undefined;
    let lines = 0;
    for (const row of rows.split('\n')) {
      const [added, removed, ...name] = row.split('\t');
      if (/^\d+$/.test(added) && /^\d+$/.test(removed) && fileKind(name.join('\t')) === 'code') lines += Number(added) + Number(removed);
    }
    return lines;
  };

  /** What one tool result did, as the steps the rules read, with what a command's checks can be kept as. */
  const stepsOf = (event, cwd) => {
    const tool = event?.toolName;
    if (typeof tool !== 'string' || !tool || ONLY_READS.has(tool)) return null;
    const input = event.input && typeof event.input === 'object' ? event.input : {};
    const failed = event.isError === true;

    if (tool === 'bash') {
      const command = typeof input.command === 'string' ? input.command : '';
      const facts = command ? commandFacts(command) : [];
      const top = facts.length ? topOf(cwd) : null;
      if (!top) return null;
      const structured = event.structuredContent && typeof event.structuredContent === 'object' ? event.structuredContent : {};
      const exitCode = Number.isInteger(structured.exit_code) ? structured.exit_code : null;
      const output = typeof structured.output === 'string' ? structured.output : '';
      // A command that was not found, could not start or never ended is not a check that ran.
      const ran = exitCode !== null && exitCode !== 126 && exitCode !== 127;
      const shown = withoutSecrets(command);
      const steps = facts.map(fact => {
        const told = fact.kind === 'model' ? { ...fact, spec: modelNamed(fact.spec) } : fact;
        if (!ran) return { type: 'command', command: shown, facts: [told], outcome: null, ran: false };
        const outcome = outcomeOf(fact, facts, exitCode, output);
        return {
          type: 'command',
          command: shown,
          facts: [told],
          outcome,
          ...(fact.kind === 'model' ? { counts: outcome === 'passed' && countsIn(output) } : {}),
          ...(fact.kind === 'commit' && outcome === 'passed' ? { changed: changedIn(top) } : {}),
        };
      });
      const seconds = structured.wall_time_seconds;
      return { top, steps, checked: { shown, durationMs: facts.length === 1 && Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined } };
    }

    // A read, an edit or a skill that failed did nothing.
    if (failed) return null;
    if (tool === 'load_skill') {
      const name = typeof event.details?.name === 'string' && event.details.name ? event.details.name : skillRead({ tool, input });
      return name ? { top: null, steps: [{ type: 'skill', name }] } : null;
    }
    if (tool === 'read') {
      const skill = skillRead({ tool, input });
      const top = topOf(cwd);
      const path = top ? inRepository(top, cwd, input.path) : null;
      const steps = [...(skill ? [{ type: 'skill', name: skill }] : []), ...(path && ['spec', 'model'].includes(fileKind(path)) ? [{ type: 'read', path }] : [])];
      return steps.length ? { top, steps } : null;
    }
    if (tool === 'edit' || tool === 'write') {
      const top = topOf(cwd);
      const path = top ? inRepository(top, cwd, input.path) : null;
      if (!path) return null;
      const size = tool === 'write' ? { added: linesIn(input.content), removed: 0 } : editSize(input, event.details);
      return { top, steps: [{ type: 'edit', path, ...size }] };
    }
    return { top: null, steps: [{ type: 'tool', name: tool }] };
  };

  /** The name a check's result is kept under, for each thing it answered, or none when it cannot be named. */
  const checksNamed = (fact, outcome, top, cwd) => {
    const folder = inRepositoryOrTop(top, cwd, fact.dir);
    if (folder === null) return [];
    const within = folder ? `:${folder}` : '';
    if (fact.kind !== 'test') return fact.whole ? [`suite:${fact.kind}${within}`] : [];
    if (fact.whole) return [`suite:test${within}`];
    if (fact.filtered || !fact.files?.length) return [];
    const files = fact.files.map(named => inRepository(top, resolve(cwd, fact.dir ?? '.'), named));
    // Each name has to be a file of this repository, and a failure of several files is not placed on one.
    if (files.some(path => !path || !isFile(join(top, path))) || (outcome === 'failed' && files.length > 1)) return [];
    return files.map(path => `test:${path}`);
  };

  /** The folder a check ran in, from the repository's top: empty for the top itself, null for one outside it. */
  const inRepositoryOrTop = (top, cwd, dir) => {
    const real = realOf(resolve(cwd, typeof dir === 'string' && dir ? dir : '.'));
    return real === top ? '' : inRepository(top, cwd, real);
  };

  /** Each check the run made, kept for the content it ran on: the files as they are, committed or not. */
  const keepChecks = ({ top, steps, checked }, cwd) => {
    const results = steps.filter(step => step.ran !== false && CHECKS.includes(step.facts[0].kind) && (step.outcome === 'passed' || step.outcome === 'failed'));
    const named = results.flatMap(step => checksNamed(step.facts[0], step.outcome, top, cwd).map(check => ({ check, outcome: step.outcome })));
    if (!named.length) return;
    const tree = workingTree(top);
    if (!tree) return;
    const head = commitOf(top, 'HEAD');
    for (const { check, outcome } of named) {
      try {
        recordEvidence(record.home, record.slug, { check, tree, outcome, source: 'run', head, by: record.run, command: checked.shown, durationMs: checked.durationMs }, now());
      } catch {
        // A result that cannot be kept is not kept.
      }
    }
  };

  const signalsOf = () => Object.entries(state.said).map(([key, line]) => ({ key, signal: line.signal, at: line.at, ...(line.wants ? { followed: Boolean(state.followed[key]) } : {}) }));

  return {
    result(event, cwd) {
      try {
        if (!load()) return null;
        const seen = stepsOf(event, cwd);
        if (!seen) return null;
        const at = new Date(now()).toISOString();
        const lines = [];
        for (const step of seen.steps) {
          // A model written or checked in this run may name new files, so the models are read again when next needed.
          if ((step.type === 'edit' && fileKind(step.path) === 'model') || step.facts?.[0]?.kind === 'model') models = null;
          const observed = observe(state, { at, ...step }, contextFor(seen.top, step));
          state = observed.state;
          lines.push(...observed.lines);
        }
        try {
          if (seen.checked) keepChecks(seen, cwd);
        } catch {
          // The ledger is told what it can be. The run goes on either way.
        }
        const text = JSON.stringify(state);
        if (text !== kept) {
          kept = text;
          record = { ...record, state, card: cardOf(state), measures: measuresOf(state), signals: signalsOf(), updatedAt: at };
          try {
            atomicJson(file, record);
          } catch {
            // What could not be written now is written with the next call.
            kept = '';
          }
        }
        if (record.speaks !== true || !lines.length) return null;
        return renderLines(lines, record).join('\n') || null;
      } catch {
        return null;
      }
    },
  };
}
