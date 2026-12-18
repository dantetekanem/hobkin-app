/**
 * The pulse of one build run (097-build-pulse): it is told what each tool call did, keeps what was seen, and gives back
 * the lines to add to that call's result. A line is said when something is missing at the moment it matters: the
 * language's skill at the first edit, the spec before code, the model before a file it governs, a failing test before
 * the change, a check after a long stretch of edits. Each is said once and never about something already seen. It also
 * says what it saw (red, green, a model that counts), and when the outcome is recorded it gives the card: seen, tested,
 * proved, felt and understood, each with what was witnessed or why it is blank.
 *
 * Both arms keep the same facts, so they can be compared; only the speaking arm gets lines. Pure: nothing here reads a
 * file or the clock, and the state is plain data that is kept beside the run. `_specs/tla/work/BuildPulse.tla` is the
 * model of these rules.
 */
import { fileKind, isVisible, languageOf, skillFor, skillsFor } from './build-facts.mjs';

/** Edits of code since the last check before the loop line is said. */
export const COLD_AT = 12;
/** Lines changed outside tests before a commit gets the size line. */
export const SIZE_AT = 200;
const MOST_KEPT = 20;
const MOST_COMMAND = 160;
const FINISHED = ['branch', 'pr'];

/** A run's pulse before its first tool call. A spec already on the branch counts as seen. */
export function startPulse({ specOnBranch = false } = {}) {
  return {
    facts: specOnBranch ? { spec: { at: null, path: null } } : {},
    said: {},
    followed: {},
    since: 0,
    checks: 0,
    cold: 0,
    coldLines: 0,
    edits: 0,
    lines: { code: 0, test: 0 },
    languages: {},
    governed: [],
    visible: [],
    first: {},
    lastTest: null,
    outcome: null,
    card: null,
  };
}

const clip = text => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MOST_COMMAND);
const modelOf = path => path.replace(/\.cfg$/, '.tla');

/**
 * What one tool call adds to what the run did, and the lines it earns. `event` is `skill`, `read`, `edit`, `command`
 * (with the facts `commandFacts` read from it and how its check ended) or `tool` (any other tool, by name). `context`
 * holds what does not change in a run: whether this arm speaks, the skills it can load, which model governs which file,
 * which files other unfinished items change, and how to say a file's language.
 */
export function observe(state, event, context) {
  const next = structuredClone(state);
  const lines = [];
  const at = event.at ?? null;
  const speaks = context.speaks === true;

  const see = (fact, detail = {}) => {
    if (next.facts[fact]) return false;
    next.facts[fact] = { at, ...detail };
    // A line that named this, or something that does as well, is followed now.
    for (const [key, line] of Object.entries(next.said)) if ((line.wants === fact || line.also?.includes(fact)) && !next.followed[key]) next.followed[key] = at;
    return true;
  };
  // A line for something missing: once, only from the speaking arm, and never when the thing it wants was already seen.
  // `also` is what does as well as `wants`, such as another skill that covers the same language.
  const ask = (signal, key, values, wants = null, also = []) => {
    if (!speaks || next.said[key] || (wants && next.facts[wants])) return;
    next.said[key] = { at, signal, ...(wants ? { wants } : {}), ...(also.length ? { also } : {}) };
    lines.push({ signal, values });
  };
  // A line for something seen, once.
  const confirm = (signal, key, values) => {
    if (!speaks || next.said[key]) return;
    next.said[key] = { at, signal };
    lines.push({ signal, values });
  };
  const checkRan = () => {
    next.since = 0;
    next.checks += 1;
  };

  if (event.type === 'skill' && event.name) see(`skill:${event.name}`);

  if (event.type === 'read' && event.path) {
    const kind = fileKind(event.path);
    if (kind === 'spec') see('spec', { path: event.path });
    if (kind === 'model') see(`model:${modelOf(event.path)}`);
  }

  if (event.type === 'tool' && /^(?:chrome_|browser_)|(?:chrome|browser|playwright|screenshot)/i.test(event.name ?? '')) see('look', { by: event.name });

  if (event.type === 'edit' && event.path) {
    const { path } = event;
    const kind = fileKind(path);
    const language = languageOf(path);
    const changed = Math.max(0, event.added ?? 0) + Math.max(0, event.removed ?? 0);
    next.edits += 1;
    if (kind === 'spec') see('spec', { path });
    if (kind === 'model') see(`model:${modelOf(path)}`);

    if (language && language !== 'tla') {
      // Any skill that covers the language counts as knowing it: one the run read is the one named, so it is never asked for again.
      const read = Object.keys(next.facts).filter(fact => fact.startsWith('skill:')).map(fact => fact.slice('skill:'.length));
      const matching = skillsFor(language, context.skills);
      const skill = matching.find(name => read.includes(name)) ?? matching[0] ?? null;
      const also = matching.filter(name => name !== skill).map(name => `skill:${name}`);
      if (skill && !next.languages[language]) next.languages[language] = { at, skill, had: Boolean(next.facts[`skill:${skill}`]) };
      if (skill) ask('know', `know:${language}`, { language: context.label?.(path, language) ?? language, skill, path }, `skill:${skill}`, also);
    }

    if (kind === 'code' || kind === 'test') {
      if (context.specs && next.first.specBeforeCode === undefined) next.first.specBeforeCode = Boolean(next.facts.spec);
      if (context.specs) ask('spec', 'spec', { path }, 'spec');
      next.lines[kind] += changed;
      next.since += 1;
      if (next.since === (context.coldAt ?? COLD_AT)) {
        next.cold += 1;
        if (speaks) {
          next.coldLines += 1;
          lines.push({ signal: 'loop', values: { edits: next.since } });
        }
      }
    }

    if (kind === 'code') {
      if (next.first.redBeforeCode === undefined) next.first.redBeforeCode = Boolean(next.facts.red);
      ask('red', 'red', { path }, 'red');
      for (const model of (context.models?.[path] ?? []).slice(0, 2)) {
        if (next.first.modelBeforeGoverned === undefined) next.first.modelBeforeGoverned = Boolean(next.facts[`model:${model}`]);
        if (!next.governed.includes(model) && next.governed.length < MOST_KEPT) next.governed.push(model);
        ask('model', `model:${model}`, { path, model }, `model:${model}`);
      }
      const machine = context.machines?.[path];
      if (machine) ask('machine', `machine:${path}`, { path, machine });
      const other = context.others?.[path];
      if (other) ask('whole', `whole:${other.id}`, { path, item: other.title, id: other.id });
      if (isVisible(path) && !next.visible.includes(path) && next.visible.length < MOST_KEPT) next.visible.push(path);
    }
  }

  if (event.type === 'command' && event.ran !== false) {
    const passed = event.outcome === 'passed';
    const command = clip(event.command);
    for (const fact of event.facts ?? []) {
      if (fact.kind === 'test') {
        checkRan();
        if (event.outcome === 'failed') {
          next.lastTest = { ok: false, command, at };
          if (see('red', { command })) confirm('red-seen', 'red-seen', { command });
        } else if (passed) {
          next.lastTest = { ok: true, command, at };
          if (next.facts.red) {
            if (see('green', { command })) confirm('green-seen', 'green-seen', { command });
          } else see('passed', { command });
        }
      } else if (fact.kind === 'typecheck' || fact.kind === 'lint') checkRan();
      else if (fact.kind === 'model') {
        checkRan();
        see(`model:${fact.spec}`);
        if (passed && event.counts === true && see(`counts:${fact.spec}`)) confirm('model-counts', `counts:${fact.spec}`, { model: fact.spec });
      } else if (fact.kind === 'look') see('look', { by: command });
      else if (fact.kind === 'guide' && passed && fact.worked) {
        see('felt', { by: command });
        see('look', { by: command });
      } else if (fact.kind === 'evidence' && passed) see('evidence');
      else if (fact.kind === 'push' && passed) {
        see('pushed');
        if (context.hosted) ask('checks', 'checks', {}, 'evidence');
      } else if (fact.kind === 'commit' && passed) {
        const size = Number.isSafeInteger(event.changed) ? event.changed : next.lines.code;
        if (size > (context.sizeAt ?? SIZE_AT)) ask('size', 'size', { lines: size });
        if (next.visible.length) ask('seen', 'seen', { path: next.visible[0] }, 'look');
      } else if (fact.kind === 'record' && passed && fact.state) {
        // A run that finished stays finished: what it records after, a follow-up or the item opened again, is not its outcome.
        if (FINISHED.includes(fact.state) || !FINISHED.includes(next.outcome?.state)) next.outcome = { state: fact.state, at };
        if (FINISHED.includes(fact.state)) {
          if (next.visible.length && next.first.lookBeforeOutcome === undefined) next.first.lookBeforeOutcome = Boolean(next.facts.look);
          next.card = cardOf(next);
          if (speaks) lines.push({ signal: 'card', values: { card: next.card } });
        }
      }
    }
  }

  return { state: next, lines };
}

/**
 * The card: the five things a finished change is, each with what the run was seen to do or why it is blank. Only what
 * a tool call showed fills a slot; nothing an agent writes about itself does.
 */
export function cardOf(state) {
  const { facts } = state;
  const skills = Object.keys(facts).filter(fact => fact.startsWith('skill:')).map(fact => fact.slice('skill:'.length)).sort();
  const unchecked = state.governed.filter(model => !facts[`counts:${model}`]);

  let tested;
  if (state.lastTest && !state.lastTest.ok && facts.green) tested = { filled: false, why: 'last-run-failed', command: state.lastTest.command };
  else if (facts.red && facts.green) tested = { filled: true, red: facts.red.command, green: facts.green.command };
  else if (facts.red) tested = { filled: false, why: 'still-red', command: facts.red.command };
  else tested = { filled: false, why: facts.passed ? 'no-red' : 'no-check' };

  let proved;
  if (!state.governed.length) proved = { filled: false, why: 'nothing-governed' };
  else if (unchecked.length) proved = { filled: false, why: 'model-not-checked', models: unchecked };
  else proved = { filled: true, models: [...state.governed] };

  return {
    seen: facts.look ? { filled: true, by: facts.look.by } : { filled: false, why: 'nothing-looked-at' },
    tested,
    proved,
    felt: facts.felt ? { filled: true } : { filled: false, why: 'no-guide-run' },
    understood: facts.spec ? { filled: true, spec: facts.spec.path, skills } : { filled: false, why: 'no-spec' },
  };
}

/**
 * What the run did, as the yes and no answers the two arms are compared on. Null where the question does not apply to
 * this run, so it counts neither for nor against an arm.
 */
export function measuresOf(state) {
  const { facts, first } = state;
  const languages = Object.values(state.languages);
  const editedCode = first.redBeforeCode !== undefined;
  const governed = state.governed.length > 0;
  return {
    skillBeforeEdit: languages.length ? languages.every(language => language.had) : null,
    specBeforeCode: first.specBeforeCode ?? null,
    redBeforeCode: first.redBeforeCode ?? null,
    redThenGreen: editedCode ? Boolean(facts.red && facts.green) : null,
    modelBeforeGoverned: first.modelBeforeGoverned ?? null,
    modelChecked: governed ? state.governed.every(model => Boolean(facts[`counts:${model}`])) : null,
    lookBeforeOutcome: state.visible.length ? first.lookBeforeOutcome ?? Boolean(facts.look) : null,
    coldStretches: state.cold,
    finished: FINISHED.includes(state.outcome?.state),
  };
}
