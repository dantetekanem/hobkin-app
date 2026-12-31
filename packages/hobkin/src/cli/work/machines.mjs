import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicJson } from '../config.mjs';
import { findJava, jarPath } from '../proof/tools.mjs';
import { paths, readKeptJson } from './store.mjs';

/**
 * The state machines a project's state-machines look found (_specs/050-tla-proofs), as it pipes them to `hobkin work machines <project>`: each
 * machine's name and the files it lives in, with the time and whether Java and TLC were found when the list came in. Readiness reads it, and a
 * change to a machine's file that no model covers is sent back to its branch for that model (`yolo-pass.mjs`). The prose under "State
 * machines" in the project file is the look's notes, and nothing here reads it.
 */

const MOST_MACHINES = 100;
const MOST_FILES = 100;
const LONGEST_NAME = 80;
const LONGEST_MODEL = 200;

const machinesFile = (root, slug) => join(paths(root, slug).directory, 'machines.json');

/**
 * Whether the TLA+ tools are in this home, without waiting for Java to answer. Setup puts the pinned jar in only after it found Java or
 * installed it, so the jar stands for both.
 */
export const toolsHere = root => existsSync(jarPath(root));

/** Whether a check could run now: the pinned jar is here and a Java that TLC can use answers. Java is asked only when the jar is here. */
export const toolsFound = async root => toolsHere(root) && Boolean((await findJava({ home: root })).path);

/** The last list a look recorded, or null when none has. */
export const readMachines = (root, slug) => readKeptJson(machinesFile(root, slug), null);

const isOneLine = text => typeof text === 'string' && text.trim().length > 0 && !/[\r\n]/.test(text);
const projectPath = path => (typeof path === 'string' ? path.trim().replace(/^\.\//, '') : '');
const insideProject = path => isOneLine(path) && !path.startsWith('/') && !path.split('/').includes('..');

function machineOf({ name, files, model } = {}) {
  if (!isOneLine(name) || name.trim().length > LONGEST_NAME) throw Error(`name is the machine's name, in one line of at most ${LONGEST_NAME} characters.`);
  const paths = Array.isArray(files) ? files.map(projectPath) : [];
  if (!paths.length || paths.length > MOST_FILES || !paths.every(insideProject)) {
    throw Error(`files are the paths in the project that ${name.trim()} lives in, from its top folder: at least one and at most ${MOST_FILES}.`);
  }
  if (model !== undefined && model !== null && (!isOneLine(model) || model.trim().length > LONGEST_MODEL)) {
    throw Error(`model is the spec or module name for ${name.trim()}, in one line of at most ${LONGEST_MODEL} characters.`);
  }
  return {
    name: name.trim(),
    files: [...new Set(paths)],
    ...(model !== undefined && model !== null ? { model: model.trim() } : {}),
  };
}

/**
 * What one state-machines look found, replacing the last list. `tlc` is Hobkin's own word on whether the tools were found, never the look's.
 * An empty list says the look found no machine.
 */
export function recordMachines(root, slug, report, { tlc, now = Date.now() } = {}) {
  if (!Array.isArray(report?.machines) || report.machines.length > MOST_MACHINES) {
    throw Error(`machines is a list of each state machine the look found, at most ${MOST_MACHINES}, and an empty list when it found none.`);
  }
  const record = { at: new Date(now).toISOString(), tlc: tlc === true, machines: report.machines.map(machineOf) };
  atomicJson(machinesFile(root, slug), record);
  return record;
}

const normalizeIdentity = text => String(text ?? '').trim().replace(/\.tla$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function specIdentifiesMachine(specEntry, machine) {
  const declared = Array.isArray(specEntry.machines) ? specEntry.machines.map(normalizeIdentity).filter(Boolean) : [];
  const nameNorm = normalizeIdentity(machine.name);
  const modelRaw = machine.model ? String(machine.model).trim().replace(/^\.\//, '') : null;
  const modelNorm = modelRaw ? normalizeIdentity(basename(modelRaw)) : null;

  if (declared.length) {
    return (Boolean(nameNorm) && declared.includes(nameNorm)) || (Boolean(modelNorm) && declared.includes(modelNorm));
  }
  const specRaw = String(specEntry.spec ?? '').trim().replace(/^\.\//, '');
  const specStem = normalizeIdentity(basename(specRaw));
  const specModule = normalizeIdentity(specEntry.module);
  if (modelRaw) {
    return specRaw === modelRaw || (Boolean(modelNorm) && (modelNorm === specModule || modelNorm === specStem));
  }
  return Boolean(nameNorm) && (nameNorm === specModule || nameNorm === specStem);
}

function specCoversMachineFile(specEntry, machine, file, sharedFile) {
  if (!(specEntry.covers ?? []).includes(file)) return false;
  const hasExplicitMachines = Array.isArray(specEntry.machines) && specEntry.machines.length > 0;
  if (hasExplicitMachines || sharedFile || machine.model) {
    return specIdentifiesMachine(specEntry, machine);
  }
  return true;
}

/** A file listed by at least this many registered machines is a shared project hub (e.g., routes, app bootstrap, schema) rather than one machine's dedicated implementation. */
const HUB_FILE_MACHINES = 5;

/**
 * The machines a change touches with no model to answer for it: each one with the files it touches that no matching spec at the change's head
 * covers. When multiple registered machines share a file, a spec covering that file satisfies only machines whose identity matches the spec
 * (`\* machine:`, `MODULE` name, spec filename, or the machine's `model`).
 *
 * A machine that owns dedicated (non-hub) files is only implicated when at least one of its dedicated files changed, so editing a shared hub
 * wiring file such as `src/app.rs` or `config/routes.rb` never fires dozens of unrelated state-machine holds on a small change.
 */
export function unmodeledIn(machines = [], unit = {}) {
  const touched = new Set(unit.paths ?? []);
  const specs = unit.models ?? [];
  const fileCounts = new Map();
  for (const machine of machines) {
    for (const file of new Set(machine.files ?? [])) {
      fileCounts.set(file, (fileCounts.get(file) ?? 0) + 1);
    }
  }
  const isHub = file => (fileCounts.get(file) ?? 0) >= HUB_FILE_MACHINES;
  return machines
    .map(machine => {
      const declared = [...new Set(machine.files ?? [])];
      const hasSpecific = declared.some(file => !isHub(file));
      const unmodeled = declared.filter(file => {
        if (!touched.has(file)) return false;
        const sharedFile = (fileCounts.get(file) ?? 0) > 1;
        return !specs.some(specEntry => specCoversMachineFile(specEntry, machine, file, sharedFile));
      });
      const files = hasSpecific
        ? unmodeled.filter(file => !isHub(file))
        : (unmodeled.length >= 2 || (declared.length === 1 && unmodeled.length === 1) ? unmodeled : []);
      return { name: machine.name, files, ...(machine.model ? { model: machine.model } : {}) };
    })
    .filter(({ files }) => files.length);
}
